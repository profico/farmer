import { aliasedTable, and, asc, eq, gte, isNull, lte, ne } from "drizzle-orm";

import { db } from "../db";
import { project, projectMember, task, timeEntry } from "../db/schema/domain";
import { memberWorkingHoursDay } from "../db/schema/schedule";
import { memberSlackIdentity, slackInstallation } from "../db/schema/slack";
import { addDaysToKey, dayKeyInTz, weekdayInTz } from "../lib/time";
import { defaultDayRow } from "../lib/working-day";
import { ctxAccess, ctxTimezone } from "./context";
import { assertUserInOrg } from "./guards";
import { holidaysService } from "./holidays.service";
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

/** The person's week, indexed 0 = Sunday, with the defaults filled in. */
const weekOf = async (ctx: Ctx, userId: string) => {
	const rows = await db.query.memberWorkingHoursDay.findMany({
		where: and(
			eq(memberWorkingHoursDay.organizationId, ctx.organizationId),
			eq(memberWorkingHoursDay.userId, userId),
		),
	});
	return Array.from(
		{ length: 7 },
		(_, day) => rows.find((r) => r.dayOfWeek === day) ?? defaultDayRow(day),
	);
};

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
			weekOf(ctx, userId),
			holidaysService.holidaySetForRange(
				ctx,
				today,
				addDaysToKey(today, AHEAD_DAYS),
			),
			sharedProjects(ctx, userId),
			slackUrl(ctx, userId),
		]);
		const isDayOff = (date: string) =>
			holidays.has(date) || !week[weekdayInTz(date, tz)]?.enabled;
		// Blanked before the merge, so a split range cannot tell that the type
		// changed.
		const showType = access.canViewPerson(userId);
		const away = mergeAwayDays(
			days.map((d) => ({ date: d.date, type: showType ? d.type : null })),
			isDayOff,
		);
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
};
