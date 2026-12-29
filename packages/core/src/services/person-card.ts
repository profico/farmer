import {
	aliasedTable,
	and,
	asc,
	eq,
	gte,
	inArray,
	isNull,
	lte,
	ne,
} from "drizzle-orm";

import { db } from "../db";
import { member } from "../db/schema/auth";
import { project, projectMember, task, timeEntry } from "../db/schema/domain";
import { memberWorkingHoursDay } from "../db/schema/schedule";
import { memberSlackIdentity, slackInstallation } from "../db/schema/slack";
import { addDaysToKey, dayKeyInTz, weekdayInTz } from "../lib/time";
import { defaultDayRow } from "../lib/working-day";
import { ctxAccess, ctxTimezone } from "./context";
import { assertUserInOrg } from "./guards";
import { holidaysService } from "./holidays.service";
import { membersService } from "./members.service";
import type { Ctx } from "./types";

/** How far ahead the card looks for time off. */
const AHEAD_DAYS = 30;
const SHARED_PROJECTS = 4;

export type AwayRange = {
	from: string;
	to: string;
	/** The absence task's name ("Vacation"). Null unless the caller may see
	 *  the person's time off (`Access.canViewPerson`). */
	type: string | null;
};

export type PersonCard = {
	/** Today in the org timezone, so the card can tell "away now" from "soon". */
	today: string;
	/** Time off from today on, merged into ranges. The first one covers today
	 *  when the person is away today. */
	away: AwayRange[];
	/** The name of today's public holiday, if it is one. */
	holidayToday: string | null;
	/** Today's working hours, "HH:mm" in the org timezone; null on a day off. */
	hoursToday: { start: string; end: string } | null;
	/** Active projects that both the caller and the person are on. */
	sharedProjects: { id: string; name: string; icon: string | null }[];
	/** A `slack://` deep link to a DM, when the person is matched in Slack. */
	slackUrl: string | null;
};

/** Merges absence days into ranges. Two days join when every day between
 *  them is a day off for the person (a weekend, a holiday), so a Friday and
 *  the next Monday make one range and a working Tuesday splits one. */
export const mergeAwayDays = (
	days: { date: string; type: string | null }[],
	isDayOff: (date: string) => boolean,
): AwayRange[] => {
	const ranges: AwayRange[] = [];
	for (const day of days) {
		const last = ranges.at(-1);
		if (
			last &&
			last.type === day.type &&
			onlyDaysOffBetween(last.to, day.date, isDayOff)
		) {
			last.to = day.date;
		} else {
			ranges.push({ from: day.date, to: day.date, type: day.type });
		}
	}
	return ranges;
};

const onlyDaysOffBetween = (
	from: string,
	to: string,
	isDayOff: (date: string) => boolean,
) => {
	for (let d = addDaysToKey(from, 1); d < to; d = addDaysToKey(d, 1)) {
		if (!isDayOff(d)) return false;
	}
	return true;
};

const awayDays = (ctx: Ctx, userId: string, from: string) =>
	db
		.selectDistinct({ date: timeEntry.date, type: task.name })
		.from(timeEntry)
		.innerJoin(task, eq(timeEntry.taskId, task.id))
		.where(
			and(
				eq(timeEntry.organizationId, ctx.organizationId),
				eq(timeEntry.userId, userId),
				eq(task.isAbsence, true),
				gte(timeEntry.date, from),
				lte(timeEntry.date, addDaysToKey(from, AHEAD_DAYS)),
			),
		)
		.orderBy(asc(timeEntry.date), asc(task.name));

/** The days of everybody who is in the organization and not archived. */
const awayDaysOfAll = async (ctx: Ctx, from: string) => {
	const [rows, archived] = await Promise.all([
		db
			.selectDistinct({
				userId: timeEntry.userId,
				date: timeEntry.date,
				type: task.name,
			})
			.from(timeEntry)
			.innerJoin(task, eq(timeEntry.taskId, task.id))
			.innerJoin(
				member,
				and(
					eq(member.organizationId, timeEntry.organizationId),
					eq(member.userId, timeEntry.userId),
				),
			)
			.where(
				and(
					eq(timeEntry.organizationId, ctx.organizationId),
					eq(task.isAbsence, true),
					gte(timeEntry.date, from),
					lte(timeEntry.date, addDaysToKey(from, AHEAD_DAYS)),
				),
			)
			.orderBy(asc(timeEntry.date), asc(task.name)),
		membersService.archivedUserIds(ctx),
	]);
	const byUser = new Map<string, { date: string; type: string }[]>();
	for (const { userId, ...day } of rows) {
		if (archived.has(userId)) continue;
		byUser.set(userId, [...(byUser.get(userId) ?? []), day]);
	}
	return byUser;
};

type WeekRows = (typeof memberWorkingHoursDay.$inferSelect)[];

/** A week, indexed 0 = Sunday, with the defaults filled in. */
const weekFrom = (rows: WeekRows) =>
	Array.from(
		{ length: 7 },
		(_, day) => rows.find((r) => r.dayOfWeek === day) ?? defaultDayRow(day),
	);

const weekRowsOf = (ctx: Ctx, userIds: string[]) =>
	db.query.memberWorkingHoursDay.findMany({
		where: and(
			eq(memberWorkingHoursDay.organizationId, ctx.organizationId),
			inArray(memberWorkingHoursDay.userId, userIds),
		),
	});

/** One person's away days as ranges. The type is blanked before the merge, so
 *  a split range cannot tell that it changed. */
const awayRanges = (
	days: { date: string; type: string }[],
	person: {
		week: ReturnType<typeof weekFrom>;
		holidays: ReadonlyMap<string, string>;
		showType: boolean;
		tz: string;
	},
) =>
	mergeAwayDays(
		days.map((d) => ({ date: d.date, type: person.showType ? d.type : null })),
		(date) =>
			person.holidays.has(date) ||
			!person.week[weekdayInTz(date, person.tz)]?.enabled,
	);

const sharedProjects = (ctx: Ctx, userId: string) => {
	const mine = aliasedTable(projectMember, "mine");
	return db
		.select({ id: project.id, name: project.name, icon: project.icon })
		.from(projectMember)
		.innerJoin(
			mine,
			and(
				eq(mine.projectId, projectMember.projectId),
				eq(mine.userId, ctx.userId),
				eq(mine.active, true),
			),
		)
		.innerJoin(project, eq(project.id, projectMember.projectId))
		.where(
			and(
				eq(projectMember.organizationId, ctx.organizationId),
				eq(projectMember.userId, userId),
				eq(projectMember.active, true),
				ne(project.status, "archived"),
			),
		)
		.orderBy(asc(project.name))
		.limit(SHARED_PROJECTS);
};

const slackUrl = async (ctx: Ctx, userId: string) => {
	const [row] = await db
		.select({
			slackUserId: memberSlackIdentity.slackUserId,
			teamId: slackInstallation.teamId,
		})
		.from(memberSlackIdentity)
		.innerJoin(
			slackInstallation,
			eq(slackInstallation.organizationId, memberSlackIdentity.organizationId),
		)
		.where(
			and(
				eq(memberSlackIdentity.organizationId, ctx.organizationId),
				eq(memberSlackIdentity.userId, userId),
				isNull(slackInstallation.tokenRejectedAt),
			),
		)
		.limit(1);
	return row
		? `slack://user?team=${encodeURIComponent(row.teamId)}&id=${encodeURIComponent(row.slackUserId)}`
		: null;
};

/** The hover card of a person. Every member may read it: whether someone is
 *  away is availability, like a calendar status. What KIND of time off it is
 *  stays with the people who may see their time off. */
export const personCardService = {
	get: async (
		ctx: Ctx,
		userId: string,
		opts: { now?: Date } = {},
	): Promise<PersonCard> => {
		await assertUserInOrg(ctx, userId);
		const tz = await ctxTimezone(ctx);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const [access, days, week, holidays, shared, slack] = await Promise.all([
			ctxAccess(ctx),
			awayDays(ctx, userId, today),
			weekRowsOf(ctx, [userId]).then(weekFrom),
			holidaysService.holidaySetForRange(
				ctx,
				today,
				addDaysToKey(today, AHEAD_DAYS),
			),
			sharedProjects(ctx, userId),
			slackUrl(ctx, userId),
		]);
		const showType = access.canViewPerson(userId);
		const away = awayRanges(days, { week, holidays, showType, tz });
		const todayRow = week[weekdayInTz(today, tz)];
		return {
			today,
			away,
			holidayToday: holidays.get(today) ?? null,
			hoursToday:
				!holidays.has(today) &&
				todayRow?.enabled &&
				todayRow.startTime &&
				todayRow.endTime
					? { start: todayRow.startTime, end: todayRow.endTime }
					: null,
			sharedProjects: userId === ctx.userId ? [] : shared,
			slackUrl: slack,
		};
	},

	/** Everybody's time off that touches `from` to `to`, under the rules of the
	 *  card: every member sees when, and only from today to 30 days ahead. */
	listAway: async (
		ctx: Ctx,
		input: { from?: string; to?: string } = {},
		opts: { now?: Date } = {},
	): Promise<{
		from: string;
		to: string;
		away: (AwayRange & { userId: string })[];
	}> => {
		const tz = await ctxTimezone(ctx);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const last = addDaysToKey(today, AHEAD_DAYS);
		const from = input.from ?? today;
		const to = input.to ?? last;
		if (from < today || to > last || from > to) {
			throw new Error(
				`Time off of the whole team can be read from ${today} to ${last} only.`,
			);
		}
		const [access, byUser, holidays] = await Promise.all([
			ctxAccess(ctx),
			awayDaysOfAll(ctx, today),
			holidaysService.holidaySetForRange(ctx, today, last),
		]);
		const weekRows = await weekRowsOf(ctx, [...byUser.keys()]);
		const away = [...byUser].flatMap(([userId, days]) =>
			awayRanges(days, {
				week: weekFrom(weekRows.filter((row) => row.userId === userId)),
				holidays,
				showType: access.canViewPerson(userId),
				tz,
			})
				.filter((range) => range.from <= to && range.to >= from)
				.map((range) => ({ userId, ...range })),
		);
		return {
			from,
			to,
			// The rows come in the order of the type, so a tie needs its own rule or
			// the order tells a member the type that was blanked.
			away: away.sort(
				(a, b) =>
					a.from.localeCompare(b.from) || a.userId.localeCompare(b.userId),
			),
		};
	},
};
