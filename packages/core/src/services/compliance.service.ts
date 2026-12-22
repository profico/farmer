import { and, eq, inArray, min } from "drizzle-orm";

import { db } from "../db";
import { member, user } from "../db/schema/auth";
import { project, timeEntry } from "../db/schema/domain";
import { memberProfile } from "../db/schema/people";
import {
	addDaysToKey,
	datesBetween,
	dayKeyInTz,
	monthBounds,
	QUARTER_HOUR_SECONDS,
	startOfWeekKey,
} from "../lib/time";
import { isHourlyMemberType } from "../schema/members";
import type { MonthReportInput } from "../schema/reports";
import { accessService } from "./access.service";
import { shownEmail, shownName } from "./claim-name";
import { ctxAccess, ctxTimezone, ctxWeekStartsOn } from "./context";
import { holidaysService } from "./holidays.service";
import { hourFundService, WORKING_DAY_SECONDS } from "./hour-fund.service";
import {
	ledgerByDay,
	ledgerByProject,
	ledgerByUser,
	ledgerTotal,
} from "./ledger";
import { membersService, type ResolvedMemberType } from "./members.service";
import { orgSettingsService } from "./org-settings.service";
import type { Ctx } from "./types";

// Tracking (PRD 6.2): one rule, two consumers (the Tracking report and the
// reminders), so they never disagree about who is behind.
//
// For a month with hour fund F (Settings → Hour fund, the official monthly
// figure: working days × 8h, holidays out):
// target so far = F × working days elapsed ÷ working days in the month.
// For a person who started in the month, only the days since then count.
// A working day is Monday to Friday and not a public holiday. Dividing by the
// same days that built the fund keeps every working day worth exactly 8h.
// A person's total is work plus time off. On track when total ≥ target.
// Slightly behind when within the org's tolerance (default 5%). Behind
// otherwise. Once the month is over, the target is the whole fund.
//
// "Working days elapsed" counts only days strictly before today, because
// today is still in progress. The nudge runs at 09:00, and counting today made
// a person with every earlier day logged look a day short. The totals still
// cover today, so early logging can only help a verdict. A finished month
// counts every working day it had.
//
// Who has a target: employees, full-time students and full-time contractors.
// Hourly people show their hours and no status, unless an expected-hours
// override exists. Overhead and archived people are not listed.
//
// A person's own schedule does not enter this. The fund is an org-wide figure.

export type TrackingStatus = "on_track" | "slightly_behind" | "behind";

export type TrackingRow = {
	userId: string;
	name: string;
	email: string;
	memberType: ResolvedMemberType["type"];
	workSeconds: number;
	timeOffSeconds: number;
	/** work + time off. */
	totalSeconds: number;
	/** This person's target so far, or null when no target applies to them. */
	targetSeconds: number | null;
	/** The whole month's figure for this person — their override, or the fund,
	 *  from the day they started — or null when no target applies to them. */
	monthTargetSeconds: number | null;
	/** The figure of a full month, which `prorateFund` takes a part of. */
	fundSeconds: number | null;
	/** The first day the person owes, when it is after the 1st. */
	owedFrom: string | null;
	/** The person's own days: those of the report, from `owedFrom`. */
	workingDaysInMonth: number;
	workingDaysElapsed: number;
	/** total − target; null with no target. Negative is short. */
	deltaSeconds: number | null;
	status: TrackingStatus | null;
};

export type TrackingReport = {
	year: number;
	month: number;
	/** The last day the figures cover: today, or the month's last day once it
	 *  has passed. */
	asOf: string;
	complete: boolean;
	fundSeconds: number | null;
	workingDaysInMonth: number;
	/** Working days strictly BEFORE `asOf`'s day, or every working day in the
	 *  month once it is over — today's own working day is still in progress
	 *  and is never counted as elapsed. */
	workingDaysElapsed: number;
	/** The org-wide target so far (the fund prorated), or null with no fund. */
	targetSeconds: number | null;
	tolerancePct: number;
	rows: TrackingRow[];
};

/** People the tracking machinery applies to at all. Overhead people never
 *  appear anywhere in it — the system never nags the CEO about timesheets — and
 *  neither do archived people, who cannot act on a nudge at all. */
export type CohortMember = {
	userId: string;
	name: string;
	email: string;
	memberType: ResolvedMemberType;
};

/** Both the report and the reminders answer "as of now", and `now` is how a
 *  caller says which now — every figure is a fraction of the month elapsed,
 *  and a suite that cannot choose the date can only assert what happens to be
 *  true on the day it runs. Production passes nothing and gets the real
 *  clock. `onlyUserIds` is the caller's people scope; the public methods fill
 *  it in, the reminder job leaves it empty on purpose. */
export type ComplianceOpts = {
	now?: Date;
	onlyUserIds?: ReadonlySet<string> | null;
};

/** Working days in the inclusive range: Monday to Friday, minus the org's
 *  public holidays — the same days the official monthly fund counts, so fund ÷
 *  working days is a whole 8h. The numerator and the denominator of the
 *  proration both come from here. */
export const workingDaysIn = (
	from: string,
	to: string,
	// The org calendar's date → name map, or any set-like of day keys.
	holidays: { has(key: string): boolean },
): number => {
	if (from > to) return 0;
	return datesBetween(from, to).filter((key) => {
		if (holidays.has(key)) return false;
		// UTC weekday of a bare calendar key — the key IS the calendar day.
		const weekday = new Date(`${key}T00:00:00Z`).getUTCDay();
		return weekday !== 0 && weekday !== 6;
	}).length;
};

/** The part of a month's fund that `days` of its `daysInMonth` working days
 *  are worth. To the nearest quarter hour, the unit every other figure in the
 *  app is in. With the official fund this is a whole number of 8h days; it
 *  only rounds when an admin entered a fund that is not a multiple of the
 *  days. */
const prorateFund = (fund: number, days: number, daysInMonth: number) =>
	daysInMonth === 0
		? 0
		: Math.round((fund * (days / daysInMonth)) / QUARTER_HOUR_SECONDS) *
			QUARTER_HOUR_SECONDS;

/** `prorateFund`, but a full month keeps its exact figure. */
const monthFigure = (fund: number, days: number, daysInMonth: number) =>
	days === daysInMonth ? fund : prorateFund(fund, days, daysInMonth);

/** What one working day of the month is worth. 8 h with no month figure. */
const daySecondsOf = (monthSeconds: number | null, daysInMonth: number) =>
	monthSeconds != null && daysInMonth > 0
		? Math.round(monthSeconds / daysInMonth / QUARTER_HOUR_SECONDS) *
			QUARTER_HOUR_SECONDS
		: WORKING_DAY_SECONDS;

/** The three-way verdict. Pure, so the report and the reminders share it. */
export const trackingStatusFor = (
	totalSeconds: number,
	targetSeconds: number,
	tolerancePct: number,
): TrackingStatus => {
	if (totalSeconds >= targetSeconds) return "on_track";
	if (totalSeconds >= targetSeconds * (1 - tolerancePct / 100)) {
		return "slightly_behind";
	}
	return "behind";
};

const STATUS_RANK = {
	behind: 0,
	slightly_behind: 1,
	on_track: 2,
} satisfies Record<TrackingStatus, number>;

/** A person with no member type row counts as a billable employee. */
const DEFAULT_MEMBER_TYPE = {
	type: "employee_billable",
	expectedSecondsOverride: null,
} as const;

const complianceCohort = async (
	ctx: Ctx,
	asOfMonth: { year: number; month: number },
	onlyUserIds: ReadonlySet<string> | null = null,
): Promise<CohortMember[]> => {
	const [people, types, archived] = await Promise.all([
		db
			.select({
				userId: member.userId,
				name: shownName(ctx.organizationId),
				email: shownEmail(),
			})
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.where(eq(member.organizationId, ctx.organizationId)),
		membersService.typesForMonth(ctx, asOfMonth.year, asOfMonth.month),
		membersService.archivedUserIds(ctx),
	]);

	return people
		.map((p) => ({
			...p,
			memberType: types.get(p.userId) ?? DEFAULT_MEMBER_TYPE,
		}))
		.filter(
			(p) =>
				p.memberType.type !== "employee_overhead" &&
				!archived.has(p.userId) &&
				(onlyUserIds === null || onlyUserIds.has(p.userId)),
		);
};

/** A person's month figure: their override, else the fund. */
const personFund = (
	memberType: Pick<ResolvedMemberType, "type" | "expectedSecondsOverride">,
	fundSeconds: number | null,
): number | null =>
	isHourlyMemberType(memberType.type)
		? memberType.expectedSecondsOverride
		: (memberType.expectedSecondsOverride ?? fundSeconds);

/** Where `today` falls in a month that ends on `to`. A finished month has
 *  nothing left in progress, so every one of its days counts as elapsed. A
 *  month still running counts only the days strictly before today, because
 *  today is not over yet. */
const monthProgress = (today: string, to: string) => {
	const complete = today > to;
	return {
		complete,
		asOf: complete ? to : today,
		elapsedThrough: complete ? to : addDaysToKey(today, -1),
	};
};

/** The working days of the month, and those of them that elapsed. */
const workingDaysOf = (
	today: string,
	from: string,
	to: string,
	holidays: { has(key: string): boolean },
) => ({
	inMonth: workingDaysIn(from, to, holidays),
	elapsed:
		today < from
			? 0
			: workingDaysIn(from, monthProgress(today, to).elapsedThrough, holidays),
});

const later = (a: string, b: string | null | undefined) =>
	b != null && b > a ? b : a;

/** The day from which time counts. A person who has not started yet keeps the
 *  hours they have. */
const countedFrom = (from: string, today: string, firstDay?: string) =>
	firstDay && firstDay <= today ? later(from, firstDay) : from;

/** `ledgerByUser`, but each person's time counts from their own day in `since`.
 *  A day that is not owed must not add to or take from what is. */
const ledgerSince = async (
	ctx: Ctx,
	range: { from: string; to: string },
	scope: "worked" | "absence",
	userIds: string[],
	since: ReadonlyMap<string, string>,
): Promise<Map<string, number>> => {
	const late = [...since].filter(
		([, day]) => day > range.from && day <= range.to,
	);
	const [all, own] = await Promise.all([
		ledgerByUser(ctx, range, scope, { userIds }),
		Promise.all(
			late.map(async ([userId, from]): Promise<[string, number]> => [
				userId,
				await ledgerTotal(ctx, { from, to: range.to }, scope, { userId }),
			]),
		),
	]);
	return new Map([...all, ...own]);
};

export type ExpectedFigures = {
	/** The month figure minus absence. Only an entered start date lowers it: it
	 *  becomes billed hours, and a person can join Farmer long after they
	 *  started to work. */
	month: number | null;
	/** The month figure prorated by the working days elapsed since the person's
	 *  first day, minus the absence in the same days. A vacation booked for
	 *  later never lowers it. */
	soFar: number | null;
};

/** Both Expected figures in one round of queries. `today` is a day key in the
 *  organization's zone. No access check. */
export const expectedFiguresByUser = async (
	ctx: Ctx,
	{ year, month }: MonthReportInput,
	userIds: string[],
	today: string,
): Promise<Map<string, ExpectedFigures>> => {
	if (userIds.length === 0) return new Map();
	const { from, to } = monthBounds(year, month);
	const through = monthProgress(today, to).elapsedThrough;
	const starts = await startsByUser(ctx, userIds);
	const entered = new Map<string, string>();
	const first = new Map<string, string>();
	for (const [userId, start] of starts) {
		if (start.entered) entered.set(userId, start.entered);
		first.set(userId, firstDayFrom(start));
	}
	const [holidays, fundSeconds, types, absence, absenceSoFar] =
		await Promise.all([
			holidaysService.holidaySetForRange(ctx, from, to),
			hourFundService.get(ctx, year, month),
			membersService.typesForMonth(ctx, year, month, userIds),
			ledgerSince(ctx, { from, to }, "absence", userIds, entered),
			ledgerSince(ctx, { from, to: through }, "absence", userIds, first),
		]);
	const inMonth = workingDaysIn(from, to, holidays);
	return new Map(
		userIds.map((userId): [string, ExpectedFigures] => {
			const fund = personFund(
				types.get(userId) ?? DEFAULT_MEMBER_TYPE,
				fundSeconds,
			);
			if (fund == null) return [userId, { month: null, soFar: null }];
			const start = entered.get(userId);
			const owed = monthFigure(
				fund,
				workingDaysIn(later(from, start), to, holidays),
				inMonth,
			);
			const elapsed = workingDaysIn(
				later(from, first.get(userId)),
				through,
				holidays,
			);
			return [
				userId,
				{
					month: Math.max(0, owed - (absence.get(userId) ?? 0)),
					soFar: Math.max(
						0,
						prorateFund(fund, elapsed, inMonth) -
							(absenceSoFar.get(userId) ?? 0),
					),
				},
			];
		}),
	);
};

/** The `month` figure of `expectedFiguresByUser`. No access check. */
export const expectedSecondsByUser = async (
	ctx: Ctx,
	{ year, month }: MonthReportInput,
	userIds: string[],
): Promise<Map<string, number | null>> => {
	const { from } = monthBounds(year, month);
	const figures = await expectedFiguresByUser(
		ctx,
		{ year, month },
		userIds,
		from,
	);
	return new Map([...figures].map(([userId, f]) => [userId, f.month]));
};

/** One person's targets in the month, from their own first day. */
const personTarget = (
	fundSeconds: number | null,
	owedFrom: string | null,
	month: {
		from: string;
		to: string;
		through: string;
		inMonth: number;
		holidays: { has(key: string): boolean };
	},
) => {
	const from = later(month.from, owedFrom);
	const workingDaysInMonth = workingDaysIn(from, month.to, month.holidays);
	const workingDaysElapsed = workingDaysIn(from, month.through, month.holidays);
	// Nothing is owed in a month that ended before the person started.
	const fund = from > month.to ? null : fundSeconds;
	return {
		owedFrom,
		fundSeconds,
		workingDaysInMonth,
		workingDaysElapsed,
		monthTargetSeconds:
			fund == null
				? null
				: monthFigure(fund, workingDaysInMonth, month.inMonth),
		targetSeconds:
			fund == null
				? null
				: prorateFund(fund, workingDaysElapsed, month.inMonth),
	};
};

// The rule, computed without any authorization check. Module-private: the
// public method scopes it by the caller's people, and the reminder job's entry
// point below says out loud that it runs on nobody's behalf.
const computeTracking = async (
	ctx: Ctx,
	{ year, month }: MonthReportInput,
	opts: ComplianceOpts,
): Promise<TrackingReport> => {
	const [tz, settings] = await Promise.all([
		ctxTimezone(ctx),
		orgSettingsService.get(ctx),
	]);
	const today = dayKeyInTz(opts.now ?? new Date(), tz);
	const { from, to } = monthBounds(year, month);
	const { complete, asOf } = monthProgress(today, to);
	const holidays = await holidaysService.holidaySetForRange(ctx, from, to);
	const { inMonth: workingDaysInMonth, elapsed: workingDaysElapsed } =
		workingDaysOf(today, from, to, holidays);

	const [cohort, fundSeconds] = await Promise.all([
		complianceCohort(ctx, { year, month }, opts.onlyUserIds ?? null),
		hourFundService.get(ctx, year, month),
	]);
	const tolerancePct = settings.trackingTolerancePct;
	const targetSeconds =
		fundSeconds == null
			? null
			: prorateFund(fundSeconds, workingDaysElapsed, workingDaysInMonth);
	if (cohort.length === 0 || today < from) {
		return {
			year,
			month,
			asOf,
			complete,
			fundSeconds,
			workingDaysInMonth,
			workingDaysElapsed,
			targetSeconds,
			tolerancePct,
			rows: [],
		};
	}

	const userIds = cohort.map((c) => c.userId);
	const firstDays = new Map(
		[...(await startsByUser(ctx, userIds))].map(([userId, start]) => [
			userId,
			firstDayFrom(start),
		]),
	);
	const [worked, timeOff] = await Promise.all([
		ledgerSince(ctx, { from, to: asOf }, "worked", userIds, firstDays),
		ledgerSince(ctx, { from, to: asOf }, "absence", userIds, firstDays),
	]);
	const span = {
		from,
		to,
		through: monthProgress(today, to).elapsedThrough,
		inMonth: workingDaysInMonth,
		holidays,
	};

	const rows: TrackingRow[] = cohort.map((person) => {
		const workSeconds = worked.get(person.userId) ?? 0;
		const timeOffSeconds = timeOff.get(person.userId) ?? 0;
		const totalSeconds = workSeconds + timeOffSeconds;
		// An explicit override replaces the fund for this person; an hourly
		// person has a target only through one.
		const firstDay = firstDays.get(person.userId);
		const own = personTarget(
			personFund(person.memberType, fundSeconds),
			firstDay && firstDay > from ? firstDay : null,
			span,
		);
		const target = own.targetSeconds;
		return {
			userId: person.userId,
			name: person.name,
			email: person.email,
			memberType: person.memberType.type,
			workSeconds,
			timeOffSeconds,
			totalSeconds,
			...own,
			deltaSeconds: target == null ? null : totalSeconds - target,
			status:
				target == null
					? null
					: trackingStatusFor(totalSeconds, target, tolerancePct),
		};
	});

	// Worst first: behind, then slightly behind, then on track, then the people
	// with no target — and the biggest shortfall at the top of each group.
	rows.sort((a, b) => {
		const ra = a.status == null ? 3 : STATUS_RANK[a.status];
		const rb = b.status == null ? 3 : STATUS_RANK[b.status];
		if (ra !== rb) return ra - rb;
		return (
			(a.deltaSeconds ?? 0) - (b.deltaSeconds ?? 0) ||
			a.name.localeCompare(b.name)
		);
	});

	return {
		year,
		month,
		asOf,
		complete,
		fundSeconds,
		workingDaysInMonth,
		workingDaysElapsed,
		targetSeconds,
		tolerancePct,
		rows,
	};
};

/** One period of a person's own targets — the week or the month — as the home
 *  page and the timesheet show it. */
export type PeriodTarget = {
	from: string;
	to: string;
	workingDays: number;
	/** Working days strictly before today — the same "elapsed" the Tracking
	 *  report counts — so a partly-worked today is never claimed early. */
	workingDaysElapsed: number;
	/** `workingDaysElapsed` plus today, when today is a working day. This is
	 *  the day count that goes with `targetThroughTodaySeconds`. */
	workingDaysThroughToday: number;
	/** The whole period's target, or null when no target applies. */
	targetSeconds: number | null;
	/** The target for the working days BEFORE today, from the working days
	 *  elapsed above. The verdict reads this figure. On the first
	 *  working day of a period it is 0. It is not the goal through today. */
	targetSoFarSeconds: number | null;
	/** The goal the person reads: `targetSoFarSeconds` plus today's own
	 *  working day, or the same figure when today is a weekend or a public
	 *  holiday. On the first working day of a week this is one day, not 0.
	 *  The verdict does not read it, because the day in progress must not
	 *  count against anyone. */
	targetThroughTodaySeconds: number | null;
	workSeconds: number;
	timeOffSeconds: number;
	/** work + time off — everything in the period, booked days ahead included.
	 *  For the top figure and the "to go" line, which do count a day booked
	 *  off next week as hours the period already has. */
	totalSeconds: number;
	/** work + time off through today only — never a day after it. This, not
	 *  `totalSeconds`, is what the verdict and the gap are read from, so
	 *  booking time off ahead of today cannot make someone who is behind
	 *  today read as on track. */
	totalSoFarSeconds: number;
	/** Overtime work through today. `totalSoFarSeconds` already includes it. */
	overtimeSoFarSeconds: number;
	status: TrackingStatus | null;
};

export type MyTargets = {
	today: string;
	/** What one working day is worth this month: the person's month target ÷
	 *  the month's working days — 8h with the official fund — or 8h flat when
	 *  no fund is set, so the week still has a yardstick. */
	daySeconds: number;
	tolerancePct: number;
	week: PeriodTarget;
	month: PeriodTarget;
};

export type MyDays = {
	today: string;
	days: {
		date: string;
		/** A weekday that is not a public holiday. */
		workingDay: boolean;
		loggedSeconds: number;
		monthDueSeconds: number | null;
	}[];
};

export type MyTargetsWithDays = MyTargets & {
	dayRows: MyDays["days"];
	/** No day before this one is short: the person had not started. */
	firstDay?: string;
	/** `myDaySeconds` for the months of this week. */
	daySecondsByMonth: Map<string, number | null>;
};

type MyOpts = Pick<ComplianceOpts, "now"> & { report?: TrackingReport };

export type MonthPace = {
	/** Logged (work plus time off) minus the target, at the end of each day of
	 *  the month through today. Empty when the person has no month target. */
	points: { date: string; deltaSeconds: number }[];
	targetThroughTodaySeconds: number | null;
	/** The person's month so far by project, most hours first. */
	projects: {
		projectId: string;
		name: string;
		code: string | null;
		seconds: number;
	}[];
};

const cumulativeBy = (days: Map<string, number>, upTo: string) => {
	let sum = 0;
	for (const [date, seconds] of days) if (date <= upTo) sum += seconds;
	return sum;
};

const projectNames = async (ctx: Ctx, byProject: Map<string, number>) => {
	if (byProject.size === 0) return [];
	const rows = await db
		.select({ id: project.id, name: project.name, code: project.code })
		.from(project)
		.where(
			and(
				eq(project.organizationId, ctx.organizationId),
				inArray(project.id, [...byProject.keys()]),
			),
		);
	return rows
		.map((p) => ({
			projectId: p.id,
			name: p.name,
			code: p.code,
			seconds: byProject.get(p.id) ?? 0,
		}))
		.sort((a, b) => b.seconds - a.seconds);
};

const sumOf = (map: Map<string, number>, userId: string) =>
	map.get(userId) ?? 0;

type Start = {
	/** The start date in the profile: an admin or the Harvest import set it. */
	entered: string | null;
	/** The day the person joined the organization in Farmer, or the first day
	 *  with time when that is earlier: they worked then. */
	known: string;
};

/** The first day a person can owe time for. */
const firstDayFrom = (start: Start) => start.entered ?? start.known;

/** No access check. */
const startsByUser = async (
	ctx: Ctx,
	userIds: string[],
): Promise<Map<string, Start>> => {
	const [rows, tz, logged] = await Promise.all([
		db
			.select({
				userId: member.userId,
				createdAt: member.createdAt,
				startDate: memberProfile.startDate,
			})
			.from(member)
			.leftJoin(
				memberProfile,
				and(
					eq(memberProfile.organizationId, member.organizationId),
					eq(memberProfile.userId, member.userId),
				),
			)
			.where(
				and(
					eq(member.organizationId, ctx.organizationId),
					inArray(member.userId, userIds),
				),
			),
		ctxTimezone(ctx),
		db
			.select({ userId: timeEntry.userId, first: min(timeEntry.date) })
			.from(timeEntry)
			.where(
				and(
					eq(timeEntry.organizationId, ctx.organizationId),
					inArray(timeEntry.userId, userIds),
				),
			)
			.groupBy(timeEntry.userId),
	]);
	const firstLogged = new Map(logged.map((r) => [r.userId, r.first]));
	return new Map(
		rows.map((r) => {
			const joined = dayKeyInTz(r.createdAt, tz);
			const first = firstLogged.get(r.userId);
			return [
				r.userId,
				{
					entered: r.startDate,
					known: first && first < joined ? first : joined,
				},
			];
		}),
	);
};

/** The caller's first day. Undefined for a person who is not a member. */
export const firstDayOf = async (ctx: Ctx): Promise<string | undefined> => {
	const start = (await startsByUser(ctx, [ctx.userId])).get(ctx.userId);
	return start && firstDayFrom(start);
};

export const complianceService = {
	/** What a working day of each `yyyy-MM` is worth for the caller, by the type
	 *  and the figure they had in that month. Null: no day is owed, as for an
	 *  archived person. */
	myDaySeconds: async (
		ctx: Ctx,
		months: readonly string[],
	): Promise<Map<string, number | null>> => {
		const archived = await membersService.archivedUserIds(ctx);
		if (archived.has(ctx.userId)) {
			return new Map(months.map((key) => [key, null]));
		}
		return new Map(
			await Promise.all(
				months.map(async (key): Promise<[string, number | null]> => {
					const [year = 1970, month = 1] = key.split("-").map(Number);
					const { from, to } = monthBounds(year, month);
					const [holidays, fundSeconds, types] = await Promise.all([
						holidaysService.holidaySetForRange(ctx, from, to),
						hourFundService.get(ctx, year, month),
						membersService.typesForMonth(ctx, year, month, [ctx.userId]),
					]);
					const type = types.get(ctx.userId) ?? DEFAULT_MEMBER_TYPE;
					const fund = personFund(type, fundSeconds);
					const owes =
						type.type !== "employee_overhead" &&
						(!isHourlyMemberType(type.type) || fund != null);
					return [
						key,
						owes ? daySecondsOf(fund, workingDaysIn(from, to, holidays)) : null,
					];
				}),
			),
		);
	},

	/**
	 * The caller's own week and month against the rule — for the home page and
	 * the strip on the timesheet, so how much is missing is never more than one
	 * look away, and never a different verdict than the one their lead reads on
	 * Tracking. The month is the Tracking row for this one person; the week is
	 * the same rule on the org's week: working days × a day's worth, where
	 * you should be by today = the working days elapsed × the same — elapsed
	 * meaning working days strictly BEFORE today, the same count Tracking
	 * uses, so a partly-worked today is never claimed early. The verdict and
	 * the gap are read from work + time off through today only; a day booked
	 * off later in the period still shows in the period's total and its "to
	 * go" line, but cannot make someone behind today read as on track.
	 *
	 * Nobody outside the rule gets a target — an hourly person without an
	 * override, an overhead person, someone archived — but everybody gets
	 * their hours.
	 */
	myTargets: async (ctx: Ctx, opts: MyOpts = {}): Promise<MyTargets> => {
		const [tz, weekStartsOn] = await Promise.all([
			ctxTimezone(ctx),
			ctxWeekStartsOn(ctx),
		]);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const year = Number(today.slice(0, 4));
		const month = Number(today.slice(5, 7));
		const report =
			opts.report ??
			(await computeTracking(
				ctx,
				{ year, month },
				{ now: opts.now, onlyUserIds: new Set([ctx.userId]) },
			));
		const me = report.rows[0] ?? null;
		const daySeconds = daySecondsOf(
			me?.fundSeconds ?? null,
			report.workingDaysInMonth,
		);

		const weekFrom = startOfWeekKey(today, weekStartsOn);
		const weekTo = addDaysToKey(weekFrom, 6);
		// Strictly before today — the day before, so "through yesterday" is a
		// single range endpoint rather than a special case at either end.
		const yesterday = addDaysToKey(today, -1);
		const monthRange = monthBounds(year, month);
		const userIds = [ctx.userId];
		const firstDay = await firstDayOf(ctx);
		const weekCounts = countedFrom(weekFrom, today, firstDay);
		const monthCounts = countedFrom(monthRange.from, today, firstDay);
		const [
			holidays,
			weekWork,
			weekOff,
			weekWorkSoFar,
			weekOffSoFar,
			monthWork,
			monthOff,
			weekOvertime,
			monthOvertime,
		] = await Promise.all([
			holidaysService.holidaySetForRange(ctx, weekFrom, weekTo),
			ledgerByUser(ctx, { from: weekCounts, to: weekTo }, "worked", {
				userIds,
			}),
			ledgerByUser(ctx, { from: weekCounts, to: weekTo }, "absence", {
				userIds,
			}),
			// Through today only — the range the verdict is read from, so a day
			// booked off later in the same week cannot flatter it.
			ledgerByUser(ctx, { from: weekCounts, to: today }, "worked", {
				userIds,
			}),
			ledgerByUser(ctx, { from: weekCounts, to: today }, "absence", {
				userIds,
			}),
			// The whole month, booked days ahead included — for the top figure
			// and the "to go" line only. The verdict below reads the Tracking
			// row's own total instead, which already stops at today.
			ledgerByUser(ctx, { from: monthCounts, to: monthRange.to }, "worked", {
				userIds,
			}),
			ledgerByUser(ctx, { from: monthCounts, to: monthRange.to }, "absence", {
				userIds,
			}),
			// Overtime through today, to show how much of the total is overtime.
			ledgerByUser(ctx, { from: weekCounts, to: today }, "worked", {
				userIds,
				overtimeOnly: true,
			}),
			ledgerByUser(ctx, { from: monthCounts, to: today }, "worked", {
				userIds,
				overtimeOnly: true,
			}),
		]);

		// The week has a yardstick whenever the rule applies to the person —
		// even without a fund set, at 8h a day; an hourly person without an
		// override has none, and nobody has one before the week they start.
		const weekApplies =
			me != null &&
			(!isHourlyMemberType(me.memberType) || me.fundSeconds != null) &&
			!(firstDay && firstDay > weekTo);
		const owedFrom = later(weekFrom, firstDay);
		const weekDays = workingDaysIn(owedFrom, weekTo, holidays);
		const weekElapsed = workingDaysIn(owedFrom, yesterday, holidays);
		const weekTarget = weekApplies ? weekDays * daySeconds : null;
		const weekSoFar = weekApplies ? weekElapsed * daySeconds : null;
		// Today is always inside the week, so the week's own holidays say
		// whether today is a working day.
		const todayWorks = workingDaysIn(later(today, firstDay), today, holidays);
		const weekThroughToday = weekApplies
			? (weekElapsed + todayWorks) * daySeconds
			: null;
		const weekTotal = sumOf(weekWork, ctx.userId) + sumOf(weekOff, ctx.userId);
		const weekTotalSoFar =
			sumOf(weekWorkSoFar, ctx.userId) + sumOf(weekOffSoFar, ctx.userId);
		const monthTotal =
			sumOf(monthWork, ctx.userId) + sumOf(monthOff, ctx.userId);
		const monthDays = me ?? report;
		// The Tracking row's own total already stops at today (or the month's
		// last day once it is over) — reusing it instead of a second month
		// query is what keeps this verdict from ever disagreeing with
		// Tracking's, and it inherits any later change to what "today" means
		// there for free.
		const monthTotalSoFar = me?.totalSeconds ?? monthTotal;

		return {
			today,
			daySeconds,
			tolerancePct: report.tolerancePct,
			week: {
				from: weekFrom,
				to: weekTo,
				workingDays: weekDays,
				workingDaysElapsed: weekElapsed,
				workingDaysThroughToday: weekElapsed + todayWorks,
				targetSeconds: weekTarget,
				targetSoFarSeconds: weekSoFar,
				targetThroughTodaySeconds: weekThroughToday,
				workSeconds: sumOf(weekWork, ctx.userId),
				timeOffSeconds: sumOf(weekOff, ctx.userId),
				totalSeconds: weekTotal,
				totalSoFarSeconds: weekTotalSoFar,
				overtimeSoFarSeconds: sumOf(weekOvertime, ctx.userId),
				status:
					weekSoFar == null
						? null
						: trackingStatusFor(weekTotalSoFar, weekSoFar, report.tolerancePct),
			},
			month: {
				from: monthRange.from,
				to: monthRange.to,
				workingDays: monthDays.workingDaysInMonth,
				workingDaysElapsed: monthDays.workingDaysElapsed,
				workingDaysThroughToday: monthDays.workingDaysElapsed + todayWorks,
				targetSeconds: me?.monthTargetSeconds ?? null,
				targetSoFarSeconds: me?.targetSeconds ?? null,
				targetThroughTodaySeconds:
					me?.fundSeconds == null || me.monthTargetSeconds == null
						? null
						: prorateFund(
								me.fundSeconds,
								me.workingDaysElapsed + todayWorks,
								report.workingDaysInMonth,
							),
				workSeconds: sumOf(monthWork, ctx.userId),
				timeOffSeconds: sumOf(monthOff, ctx.userId),
				totalSeconds: monthTotal,
				totalSoFarSeconds: monthTotalSoFar,
				overtimeSoFarSeconds: sumOf(monthOvertime, ctx.userId),
				status:
					me?.targetSeconds == null
						? null
						: trackingStatusFor(
								monthTotalSoFar,
								me.targetSeconds,
								report.tolerancePct,
							),
			},
		};
	},

	/** `myTargets` plus the days behind the graphs, for the web app. The tracking
	 *  report is read once and shared, so one request serves both. */
	myTargetsWithDays: async (
		ctx: Ctx,
		opts: Pick<ComplianceOpts, "now"> = {},
	): Promise<MyTargetsWithDays> => {
		const tz = await ctxTimezone(ctx);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const report = await computeTracking(
			ctx,
			{ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) },
			{ now: opts.now, onlyUserIds: new Set([ctx.userId]) },
		);
		const shared = { now: opts.now, report };
		const [targets, days, firstDay] = await Promise.all([
			complianceService.myTargets(ctx, shared),
			complianceService.myDays(ctx, shared),
			firstDayOf(ctx),
		]);
		const { from, to } = targets.week;
		const daySecondsByMonth = await complianceService.myDaySeconds(ctx, [
			...new Set([from.slice(0, 7), to.slice(0, 7)]),
		]);
		return { ...targets, dayRows: days.days, firstDay, daySecondsByMonth };
	},

	/** The caller's week and month day by day, for the graphs under the
	 *  timesheet's target tiles. Logged is work plus time off, as the tiles count
	 *  it, and includes days booked ahead: the client draws only through today.
	 *  `monthDueSeconds` is the month's prorated fund through that day, null when
	 *  no target applies. One range covers the week even when it crosses a
	 *  month. Read-only. */
	myDays: async (ctx: Ctx, opts: MyOpts = {}): Promise<MyDays> => {
		const [tz, weekStartsOn] = await Promise.all([
			ctxTimezone(ctx),
			ctxWeekStartsOn(ctx),
		]);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const year = Number(today.slice(0, 4));
		const month = Number(today.slice(5, 7));
		const monthRange = monthBounds(year, month);
		const weekFrom = startOfWeekKey(today, weekStartsOn);
		const from = weekFrom < monthRange.from ? weekFrom : monthRange.from;
		const weekTo = addDaysToKey(weekFrom, 6);
		const to = weekTo > monthRange.to ? weekTo : monthRange.to;
		const filter = { userIds: [ctx.userId] };
		const [report, holidays, work, off] = await Promise.all([
			opts.report ??
				computeTracking(
					ctx,
					{ year, month },
					{ now: opts.now, onlyUserIds: new Set([ctx.userId]) },
				),
			holidaysService.holidaySetForRange(ctx, from, to),
			ledgerByDay(ctx, { from, to }, "worked", filter),
			ledgerByDay(ctx, { from, to }, "absence", filter),
		]);
		const me = report.rows[0];
		const fund = me?.monthTargetSeconds == null ? null : me.fundSeconds;
		const owedFrom = later(monthRange.from, me?.owedFrom);
		const counted = countedFrom("", today, me?.owedFrom ?? undefined);
		let workingSoFar = 0;
		const days = datesBetween(from, to).map((date) => {
			const workingDay = workingDaysIn(date, date, holidays) > 0;
			if (workingDay && date >= owedFrom && date <= monthRange.to) {
				workingSoFar += 1;
			}
			return {
				date,
				workingDay,
				loggedSeconds:
					date < counted ? 0 : (work.get(date) ?? 0) + (off.get(date) ?? 0),
				monthDueSeconds:
					fund == null
						? null
						: prorateFund(fund, workingSoFar, report.workingDaysInMonth),
			};
		});
		return { today, days };
	},

	/** The caller's month as a line: logged minus due, day by day through
	 *  today, for the home page's pace chart. The last point equals
	 *  `myTargets().month.totalSoFarSeconds - targetThroughTodaySeconds`. Also
	 *  the caller's hours by project. Read-only. */
	myMonthPace: async (
		ctx: Ctx,
		opts: Pick<ComplianceOpts, "now"> = {},
	): Promise<MonthPace> => {
		const tz = await ctxTimezone(ctx);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const year = Number(today.slice(0, 4));
		const month = Number(today.slice(5, 7));
		const report = await computeTracking(
			ctx,
			{ year, month },
			{ now: opts.now, onlyUserIds: new Set([ctx.userId]) },
		);
		const me = report.rows[0];
		const fund = me?.monthTargetSeconds == null ? null : me.fundSeconds;
		const { from, to } = monthBounds(year, month);
		const range = { from, to: today };
		const counted = {
			from: countedFrom(from, today, me?.owedFrom ?? undefined),
			to: today,
		};
		const filter = { userIds: [ctx.userId] };
		const [holidays, work, off, byProject] = await Promise.all([
			holidaysService.holidaySetForRange(ctx, from, to),
			ledgerByDay(ctx, counted, "worked", filter),
			ledgerByDay(ctx, counted, "absence", filter),
			ledgerByProject(ctx, range, "project", filter),
		]);
		const due = (through: string) =>
			fund == null
				? 0
				: prorateFund(
						fund,
						workingDaysIn(later(from, me?.owedFrom), through, holidays),
						report.workingDaysInMonth,
					);
		const points =
			fund == null
				? []
				: datesBetween(from, today).map((date) => ({
						date,
						deltaSeconds:
							cumulativeBy(work, date) + cumulativeBy(off, date) - due(date),
					}));
		return {
			points,
			targetThroughTodaySeconds: fund == null ? null : due(today),
			projects: await projectNames(ctx, byProject),
		};
	},

	/** The Tracking report for a month, scoped by people (§4 matrix): everyone
	 *  for Admin; for anyone else themselves, the people on their list and
	 *  everyone on the projects they manage. A Member sees one row — their own. */
	tracking: async (
		ctx: Ctx,
		input: MonthReportInput,
		opts: ComplianceOpts = {},
	): Promise<TrackingReport> => {
		const access = await ctxAccess(ctx);
		const onlyUserIds = await accessService.peopleScope(ctx, access);
		return computeTracking(ctx, input, { ...opts, onlyUserIds });
	},

	/**
	 * The same report for the scheduled reminder jobs, which run it for a whole
	 * organization on nobody's behalf.
	 *
	 * There is no caller to check: the job builds an org-only Ctx with an empty
	 * `userId` (`jobs/slack-reminders.ts`), because the question it is asking is
	 * about the whole organization and nobody in particular asked it. That Ctx
	 * cannot satisfy any access check, which is precisely why the unchecked
	 * path needs a name of its own instead of a flag: being this caller
	 * requires saying so at the call site.
	 *
	 * Do not wire this to a server function or a REST route.
	 */
	trackingForReminderJob: (
		ctx: Ctx,
		input: MonthReportInput,
		opts: ComplianceOpts = {},
	): Promise<TrackingReport> => computeTracking(ctx, input, opts),

	/**
	 * The people the tracking machinery applies to — no overhead, no archived —
	 * for the same job, on the same terms as `trackingForReminderJob` above.
	 *
	 * It exists because the month-end Slack push addresses this exact set and was
	 * selecting every member of the org instead, so the message went to precisely
	 * the two groups the cohort exists to exclude: archived people, who cannot act
	 * on it, and overhead employees, whom the system deliberately never nags about
	 * timesheets.
	 *
	 * Do not wire this to a server function or a REST route.
	 */
	cohortForReminderJob: (
		ctx: Ctx,
		asOfMonth: { year: number; month: number },
	): Promise<CohortMember[]> => complianceCohort(ctx, asOfMonth),
};
