import { and, eq, gt, inArray, or } from "drizzle-orm";

import { db } from "../db";
import { project } from "../db/schema/domain";
import {
	type BudgetCadence,
	type BudgetWindow,
	budgetWindow,
} from "../lib/budget-window";
import { orgTimezone } from "../lib/org-time";
import {
	addDaysToKey,
	datesBetween,
	dayKeyInTz,
	startOfMonthKey,
} from "../lib/time";
import { ctxAccess } from "./context";
import { PROJECT_NOT_FOUND_MESSAGE } from "./guards";
import { ledgerByDay, ledgerByProject } from "./ledger";
import { agreedSecondsByProject } from "./project-shares.service";
import type { Ctx } from "./types";

/** The columns the budget arithmetic reads. */
export type BudgetProjectRow = Pick<
	typeof project.$inferSelect,
	| "id"
	| "budgetSeconds"
	| "budgetCadence"
	| "budgetByPerson"
	| "startDate"
	| "deliveryDate"
	| "budgetAmount"
	| "createdAt"
>;

/** How far through its schedule a project is, against how much of the budget
 *  it used. Whole percents. `usedPct` can pass 100. */
export type BudgetPace = { usedPct: number; timePct: number };

export type BudgetUsage = {
	projectId: string;
	cadence: BudgetCadence;
	budgetSeconds: number;
	/** Tracked time on the project inside `window`. */
	usedSeconds: number;
	/** `budgetSeconds - usedSeconds`. Negative when the project is over budget. */
	remainingSeconds: number;
	/** The current budget window, inclusive day keys (yyyy-MM-dd). A `total`
	 *  window starts on 0001-01-01 and ends today. */
	window: BudgetWindow;
	/** How far through its window the budget is. A monthly or yearly budget
	 *  always has one. A `total` budget has one only with both a start and a
	 *  delivery date. */
	pace: BudgetPace | null;
	/** `budgetAmount` times the used share, two decimals. Null unless the caller
	 *  may see money and the project has a budget amount. */
	moneyUsed: string | null;
};

const percent = (part: number, whole: number): number =>
	whole > 0 ? Math.round((part / whole) * 100) : 0;

// Day keys are UTC midnights, so the difference is a whole number of days.
const daysInclusive = (from: string, to: string): number =>
	Math.max(0, (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1);

const paceOf = (
	row: BudgetProjectRow,
	window: BudgetWindow,
	today: string,
	usedSeconds: number,
	budgetSeconds: number,
): BudgetPace | null => {
	// A total budget has a schedule only when both dates are set.
	const total = row.budgetCadence === "total";
	const startDate = total ? row.startDate : window.from;
	const deliveryDate = total ? row.deliveryDate : window.to;
	if (!startDate || !deliveryDate) return null;
	const span = daysInclusive(startDate, deliveryDate);
	const elapsed = today < startDate ? 0 : daysInclusive(startDate, today);
	return {
		usedPct: percent(usedSeconds, budgetSeconds),
		timePct: Math.min(100, percent(elapsed, span)),
	};
};

const moneyUsedOf = (
	row: BudgetProjectRow,
	usedSeconds: number,
	budgetSeconds: number,
): string | null => {
	if (row.budgetAmount == null) return null;
	return ((Number(row.budgetAmount) * usedSeconds) / budgetSeconds).toFixed(2);
};

/** A project with a budget for each person has a monthly budget: the sum of
 *  the agreed hours of its lines this month. A sum of 0 leaves it no budget.
 *  Other rows pass through. For a project in `ownOnly` the budget is the
 *  agreed hours of the caller's own line, not the sum, so a person cannot
 *  work out the lines of the others. */
const withAgreedBudget = async <T extends BudgetProjectRow>(
	ctx: Ctx,
	rows: T[],
	today: string,
	ownOnly: (projectId: string) => boolean = () => false,
): Promise<T[]> => {
	const ids = rows.filter((r) => r.budgetByPerson).map((r) => r.id);
	if (ids.length === 0) return rows;
	const month = startOfMonthKey(today);
	const [sums, own] = await Promise.all([
		agreedSecondsByProject(
			ctx,
			ids.filter((id) => !ownOnly(id)),
			month,
		),
		agreedSecondsByProject(ctx, ids.filter(ownOnly), month, ctx.userId),
	]);
	return rows.map((r) =>
		r.budgetByPerson
			? {
					...r,
					budgetCadence: "monthly",
					budgetSeconds: (ownOnly(r.id) ? own : sums).get(r.id) ?? 0,
				}
			: r,
	);
};

/** Usage of each budgeted project in its current window, with one ledger query
 *  for each distinct window. No access check: the caller decides who may see
 *  what, and `showMoney` says whose money is filled in. */
export const computeBudgetUsage = async (
	ctx: Ctx,
	rows: BudgetProjectRow[],
	opts: {
		now: Date;
		showMoney: (projectId: string) => boolean;
		/** A project with a budget for each person where the caller sees only
		 *  their own line: own agreed hours, own tracked time. */
		ownOnly?: (projectId: string) => boolean;
	},
): Promise<BudgetUsage[]> => {
	if (!rows.some((r) => r.budgetByPerson || (r.budgetSeconds ?? 0) > 0)) {
		return [];
	}
	const tz = await orgTimezone(ctx.organizationId);
	const today = dayKeyInTz(opts.now, tz);
	const ownOnly = (id: string) => opts.ownOnly?.(id) ?? false;
	const budgeted = (await withAgreedBudget(ctx, rows, today, ownOnly)).filter(
		(r) => (r.budgetSeconds ?? 0) > 0,
	);

	const placed = budgeted.map((row) => ({
		row,
		own: row.budgetByPerson && ownOnly(row.id),
		window: budgetWindow(
			row.budgetCadence,
			today,
			row.startDate ?? dayKeyInTz(row.createdAt, tz),
		),
	}));
	const byWindow = new Map<string, typeof placed>();
	for (const entry of placed) {
		const key = `${entry.own}|${entry.window.from}|${entry.window.to}`;
		byWindow.set(key, [...(byWindow.get(key) ?? []), entry]);
	}
	const used = new Map<string, number>();
	await Promise.all(
		[...byWindow.values()].map(async (group) => {
			const [first] = group;
			if (!first) return;
			const totals = await ledgerByProject(ctx, first.window, "project", {
				projectIds: group.map((g) => g.row.id),
				userId: first.own ? ctx.userId : undefined,
			});
			for (const [id, seconds] of totals) used.set(id, seconds);
		}),
	);

	return placed.map(({ row, window, own }) => {
		const budgetSeconds = row.budgetSeconds ?? 0;
		const usedSeconds = used.get(row.id) ?? 0;
		return {
			projectId: row.id,
			cadence: row.budgetCadence,
			budgetSeconds,
			usedSeconds,
			remainingSeconds: budgetSeconds - usedSeconds,
			window,
			pace: paceOf(row, window, today, usedSeconds, budgetSeconds),
			// An own line is a share of the person's month, not of the amount.
			moneyUsed:
				!own && opts.showMoney(row.id)
					? moneyUsedOf(row, usedSeconds, budgetSeconds)
					: null,
		};
	});
};

export type BudgetSeriesUnit = "day" | "week" | "month";

/** Hours of one project for each period of its budget window, past and
 *  future, so a chart can draw the whole window. */
export type BudgetSeries = {
	unit: BudgetSeriesUnit;
	today: string;
	/** The last day of the window. The last period runs to it. */
	end: string;
	/** The last day of the planned schedule: the delivery date of a total
	 *  budget, else `end`. It can lie before `end` when the delivery is past. */
	scheduleEnd: string;
	/** `start` is a day key. Future periods hold 0 seconds. */
	periods: { start: string; seconds: number }[];
};

const monthIndex = (key: string): number =>
	Number(key.slice(0, 4)) * 12 + Number(key.slice(5, 7)) - 1;

const monthStart = (from: string, offset: number): string => {
	const index = monthIndex(from) + offset;
	const month = String((index % 12) + 1).padStart(2, "0");
	return `${String(Math.floor(index / 12)).padStart(4, "0")}-${month}-01`;
};

// A yearly window is always 12 periods. The first one starts on the anniversary.
const periodStarts = (
	unit: BudgetSeriesUnit,
	from: string,
	to: string,
): string[] => {
	if (unit === "day") return datesBetween(from, to);
	if (unit === "week") {
		const count = Math.floor((daysInclusive(from, to) - 1) / 7) + 1;
		return Array.from({ length: count }, (_, i) => addDaysToKey(from, i * 7));
	}
	return Array.from({ length: 12 }, (_, i) =>
		i === 0 ? from : monthStart(from, i),
	);
};

const bucketOf = (
	unit: BudgetSeriesUnit,
	from: string,
	key: string,
): number => {
	if (unit === "day") return daysInclusive(from, key) - 1;
	if (unit === "week") return Math.floor((daysInclusive(from, key) - 1) / 7);
	return monthIndex(key) - monthIndex(from);
};

const MAX_WEEKS = 520;

type SeriesSpan = { unit: BudgetSeriesUnit; from: string; to: string };

/** The unit and the span of the series. A total budget starts on the start
 *  date, else on the first tracked day, and ends on the delivery date, else
 *  today. */
const seriesSpan = (
	row: BudgetProjectRow,
	window: BudgetWindow,
	today: string,
	byDay: Map<string, number>,
): SeriesSpan => {
	if (row.budgetCadence === "monthly") return { unit: "day", ...window };
	if (row.budgetCadence === "yearly") return { unit: "month", ...window };
	const first = [...byDay.keys()].sort()[0];
	const from = row.startDate ?? first ?? today;
	// Time tracked after the delivery date still counts in the usage, and a
	// start date in the future still gets one period.
	const to = [row.deliveryDate ?? today, today, from].reduce((a, b) =>
		a > b ? a : b,
	);
	// At most 520 weeks (10 years), so a far delivery date cannot flood the client.
	const cap = addDaysToKey(from, MAX_WEEKS * 7 - 1);
	return { unit: "week", from, to: to < cap ? to : cap };
};

export const projectBudgetsService = {
	/** The budget meter of one project. Null when it has no hours budget. Any
	 *  caller who may track on the project, as `projectsService.get` asks. It
	 *  sums the whole project's hours. On a project with a budget for each
	 *  person, a caller who cannot manage it sees their own line only. */
	usage: async (
		ctx: Ctx,
		projectId: string,
		opts: { now?: Date } = {},
	): Promise<BudgetUsage | null> => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
		const row = await db.query.project.findFirst({
			where: and(
				eq(project.id, projectId),
				eq(project.organizationId, ctx.organizationId),
			),
		});
		if (!row) throw new Error(PROJECT_NOT_FOUND_MESSAGE);
		const [usage] = await computeBudgetUsage(ctx, [row], {
			now: opts.now ?? new Date(),
			showMoney: (id) => access.canViewProjectMoney(id),
			ownOnly: (id) => !access.canManageProject(id),
		});
		return usage ?? null;
	},

	/** The hours of one project for each period of its budget window. Same
	 *  access as `usage`. Null when the project has no hours budget. Read only. */
	series: async (
		ctx: Ctx,
		projectId: string,
		opts: { now?: Date } = {},
	): Promise<BudgetSeries | null> => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
		const found = await db.query.project.findFirst({
			where: and(
				eq(project.id, projectId),
				eq(project.organizationId, ctx.organizationId),
			),
		});
		if (!found) throw new Error(PROJECT_NOT_FOUND_MESSAGE);
		const tz = await orgTimezone(ctx.organizationId);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const own = found.budgetByPerson && !access.canManageProject(projectId);
		const [row] = await withAgreedBudget(ctx, [found], today, () => own);
		if (!row || (row.budgetSeconds ?? 0) <= 0) return null;
		const window = budgetWindow(
			row.budgetCadence,
			today,
			row.startDate ?? dayKeyInTz(row.createdAt, tz),
		);
		const byDay = await ledgerByDay(ctx, window, "project", {
			projectIds: [projectId],
			userId: own ? ctx.userId : undefined,
		});
		const { unit, from, to } = seriesSpan(row, window, today, byDay);
		const periods = periodStarts(unit, from, to).map((start) => ({
			start,
			seconds: 0,
		}));
		for (const [key, seconds] of byDay) {
			// Time before the span (a late start date) goes in the first period.
			const at = Math.min(
				Math.max(bucketOf(unit, from, key), 0),
				periods.length - 1,
			);
			const period = periods[at];
			if (period) period.seconds += seconds;
		}
		const planned = row.budgetCadence === "total" ? row.deliveryDate : null;
		return { unit, today, end: to, scheduleEnd: planned ?? to, periods };
	},

	/** The budget meters of many projects, one ledger query for each distinct
	 *  window. Projects with no hours budget, and projects the caller may not
	 *  track on, are left out. Without `projectIds`: every project the caller
	 *  may track on. */
	usageMany: async (
		ctx: Ctx,
		projectIds?: string[],
		opts: { now?: Date } = {},
	): Promise<BudgetUsage[]> => {
		const access = await ctxAccess(ctx);
		const scope = access.scopeFor("member");
		const ids = (projectIds ?? scope)?.filter((id) => access.canTrackOn(id));
		if (ids && ids.length === 0) return [];
		const rows = await db.query.project.findMany({
			where: and(
				eq(project.organizationId, ctx.organizationId),
				or(eq(project.budgetByPerson, true), gt(project.budgetSeconds, 0)),
				ids ? inArray(project.id, ids) : undefined,
			),
		});
		return computeBudgetUsage(ctx, rows, {
			now: opts.now ?? new Date(),
			showMoney: (id) => access.canViewProjectMoney(id),
			ownOnly: (id) => !access.canManageProject(id),
		});
	},
};
