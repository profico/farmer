import { and, eq, gt, inArray, isNotNull } from "drizzle-orm";

import { db } from "../db";
import { project } from "../db/schema/domain";
import {
	type BudgetCadence,
	type BudgetWindow,
	budgetWindow,
} from "../lib/budget-window";
import { orgTimezone } from "../lib/org-time";
import { dayKeyInTz } from "../lib/time";
import { ctxAccess } from "./context";
import { PROJECT_NOT_FOUND_MESSAGE } from "./guards";
import { ledgerByProject } from "./ledger";
import type { Ctx } from "./types";

/** The columns the budget arithmetic reads. */
export type BudgetProjectRow = Pick<
	typeof project.$inferSelect,
	| "id"
	| "budgetSeconds"
	| "budgetCadence"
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
	/** Only for a `total` budget with both a start and a delivery date. */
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
	today: string,
	usedSeconds: number,
	budgetSeconds: number,
): BudgetPace | null => {
	if (row.budgetCadence !== "total") return null;
	const { startDate, deliveryDate } = row;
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

/** Usage of each budgeted project in its current window, with one ledger query
 *  for each distinct window. No access check: the caller decides who may see
 *  what, and `showMoney` says whose money is filled in. */
export const computeBudgetUsage = async (
	ctx: Ctx,
	rows: BudgetProjectRow[],
	opts: { now: Date; showMoney: (projectId: string) => boolean },
): Promise<BudgetUsage[]> => {
	const budgeted = rows.filter((r) => (r.budgetSeconds ?? 0) > 0);
	if (budgeted.length === 0) return [];
	const tz = await orgTimezone(ctx.organizationId);
	const today = dayKeyInTz(opts.now, tz);

	const placed = budgeted.map((row) => ({
		row,
		window: budgetWindow(
			row.budgetCadence,
			today,
			row.startDate ?? dayKeyInTz(row.createdAt, tz),
		),
	}));
	const byWindow = new Map<string, typeof placed>();
	for (const entry of placed) {
		const key = `${entry.window.from}|${entry.window.to}`;
		byWindow.set(key, [...(byWindow.get(key) ?? []), entry]);
	}
	const used = new Map<string, number>();
	await Promise.all(
		[...byWindow.values()].map(async (group) => {
			const [first] = group;
			if (!first) return;
			const totals = await ledgerByProject(ctx, first.window, "project", {
				projectIds: group.map((g) => g.row.id),
			});
			for (const [id, seconds] of totals) used.set(id, seconds);
		}),
	);

	return placed.map(({ row, window }) => {
		const budgetSeconds = row.budgetSeconds ?? 0;
		const usedSeconds = used.get(row.id) ?? 0;
		return {
			projectId: row.id,
			cadence: row.budgetCadence,
			budgetSeconds,
			usedSeconds,
			remainingSeconds: budgetSeconds - usedSeconds,
			window,
			pace: paceOf(row, today, usedSeconds, budgetSeconds),
			moneyUsed: opts.showMoney(row.id)
				? moneyUsedOf(row, usedSeconds, budgetSeconds)
				: null,
		};
	});
};

export const projectBudgetsService = {
	/** The budget meter of one project. Null when it has no hours budget. Any
	 *  caller who may track on the project, as `projectsService.get` asks. It
	 *  sums the whole project's hours, so a Member sees the project's usage. */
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
		});
		return usage ?? null;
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
				isNotNull(project.budgetSeconds),
				gt(project.budgetSeconds, 0),
				ids ? inArray(project.id, ids) : undefined,
			),
		});
		return computeBudgetUsage(ctx, rows, {
			now: opts.now ?? new Date(),
			showMoney: (id) => access.canViewProjectMoney(id),
		});
	},
};
