// What a person must do next, computed from the current state. Nothing is
// stored: an item goes away when the work is done.

import { and, eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { project } from "../db/schema/domain";
import { shortSecondsByDay } from "../lib/day-marks";
import {
	addDaysToKey,
	datesBetween,
	dayKeyInTz,
	startOfMonthKey,
	startOfWeekKey,
} from "../lib/time";
import { complianceService, firstDayOf } from "./compliance.service";
import { ctxAccess, ctxTimezone, ctxWeekStartsOn } from "./context";
import { holidaysService } from "./holidays.service";
import { WORKING_DAY_SECONDS } from "./hour-fund.service";
import { ledgerByDay } from "./ledger";
import { orgSettingsService } from "./org-settings.service";
import { projectBudgetsService } from "./project-budgets.service";
import { projectSharesService } from "./project-shares.service";
import type { Ctx } from "./types";

/** `short-day`: a past working day with too little time. `share-gap`: the
 *  caller tracked less than their share of a project. `team-gap`: people on a
 *  project the caller manages did. `budget`: such a project used 80% or more
 *  of its hours. */
export type TodoKind = "short-day" | "share-gap" | "team-gap" | "budget";

/** `high`: a full working day or more is missing, a day is empty, or a budget
 *  is over. `medium`: 2 hours or more, or a budget from 90%. */
export type TodoPriority = "high" | "medium" | "low";

export type TodoProject = {
	id: string;
	name: string;
	code: string | null;
	icon: string | null;
};

export type TodoItem = {
	/** Stable while the item exists. */
	id: string;
	kind: TodoKind;
	priority: TodoPriority;
	/** The day of a `short-day`, else null. */
	date: string | null;
	/** Null for a `short-day`. */
	project: TodoProject | null;
	/** The missing time. For a `budget`, the time left, negative when over. */
	seconds: number;
	/** How many people are short, for a `team-gap`. */
	people: number | null;
	/** How much of the hours budget is used, for a `budget`. */
	usedPct: number | null;
};

type Opts = { now?: Date };

const BUDGET_WARN_PCT = 80;
const BUDGET_MEDIUM_PCT = 90;
const MEDIUM_GAP_SECONDS = 2 * 60 * 60;

const PRIORITY_ORDER = {
	high: 0,
	medium: 1,
	low: 2,
} as const satisfies Record<TodoPriority, number>;

const gapPriority = (missingSeconds: number): TodoPriority => {
	if (missingSeconds >= WORKING_DAY_SECONDS) return "high";
	return missingSeconds >= MEDIUM_GAP_SECONDS ? "medium" : "low";
};

const budgetPriority = (
	remainingSeconds: number,
	usedPct: number,
): TodoPriority => {
	if (remainingSeconds < 0) return "high";
	return usedPct >= BUDGET_MEDIUM_PCT ? "medium" : "low";
};

/** The short days go back to the week the month starts in, and at least this
 *  far, so the last days of a month do not disappear on the first. */
const MIN_LOOKBACK_DAYS = 14;

/** The past days the week strip marks as short, the oldest first. Today is
 *  not over yet, so it is never an item. */
const shortDays = async (ctx: Ctx, opts: Opts): Promise<TodoItem[]> => {
	const [weekStartsOn, tz, settings] = await Promise.all([
		ctxWeekStartsOn(ctx),
		ctxTimezone(ctx),
		orgSettingsService.get(ctx),
	]);
	const today = dayKeyInTz(opts.now ?? new Date(), tz);
	const thisWeek = startOfWeekKey(today, weekStartsOn);
	const monthWeek = startOfWeekKey(startOfMonthKey(today), weekStartsOn);
	const lookback = addDaysToKey(thisWeek, -MIN_LOOKBACK_DAYS);
	const range = {
		from: monthWeek < lookback ? monthWeek : lookback,
		to: addDaysToKey(thisWeek, 6),
	};
	const mine = { userId: ctx.userId };
	const dates = datesBetween(range.from, range.to);
	const months = [...new Set(dates.map((date) => date.slice(0, 7)))];
	const [daySecondsByMonth, firstDay, holidays, worked, absence] =
		await Promise.all([
			complianceService.myDaySeconds(ctx, months),
			firstDayOf(ctx),
			holidaysService.holidaySetForRange(ctx, range.from, range.to),
			ledgerByDay(ctx, range, "worked", mine),
			ledgerByDay(ctx, range, "absence", mine),
		]);
	const secondsByDay = new Map(
		dates.map((date) => [
			date,
			(worked.get(date) ?? 0) + (absence.get(date) ?? 0),
		]),
	);

	const short = shortSecondsByDay({
		dates,
		firstDay,
		tolerancePct: settings.trackingTolerancePct,
		secondsByDay,
		holidays,
		today,
		daySeconds: WORKING_DAY_SECONDS,
		daySecondsByMonth,
	});
	return [...short]
		.filter(([date]) => date < today)
		.map(([date, seconds]) => ({
			id: `short-day:${date}`,
			kind: "short-day",
			// An empty day is high for a part-time person too.
			priority: secondsByDay.get(date) ? gapPriority(seconds) : "high",
			date,
			project: null,
			seconds,
			people: null,
			usedPct: null,
		}));
};

const shareGaps = async (ctx: Ctx, opts: Opts): Promise<TodoItem[]> =>
	(await projectSharesService.myGaps(ctx, opts)).map((gap) => ({
		id: `share-gap:${gap.projectId}`,
		kind: "share-gap",
		priority: gapPriority(gap.gapSeconds),
		date: null,
		project: {
			id: gap.projectId,
			name: gap.name,
			code: gap.code,
			icon: gap.icon,
		},
		seconds: gap.gapSeconds,
		people: null,
		usedPct: null,
	}));

/** The items of the projects the caller is the PM of. An Admin can manage
 *  every project, but gets only those they are assigned to as PM. */
const managedProjects = async (ctx: Ctx, opts: Opts): Promise<TodoItem[]> => {
	const access = await ctxAccess(ctx);
	const pmIds = access
		.assignments()
		.map(([projectId]) => projectId)
		.filter((projectId) => access.heldAs(projectId) === "pm");
	if (pmIds.length === 0) return [];
	const rows = await db
		.select({
			id: project.id,
			name: project.name,
			code: project.code,
			icon: project.icon,
			budgetByPerson: project.budgetByPerson,
		})
		.from(project)
		.where(
			and(
				eq(project.organizationId, ctx.organizationId),
				eq(project.status, "active"),
				inArray(project.id, pmIds),
			),
		);
	const [gaps, usages] = await Promise.all([
		projectSharesService.gapsByProject(ctx, { ...opts, othersOnly: true }),
		projectBudgetsService.usageMany(
			ctx,
			rows.map((r) => r.id),
			opts,
		),
	]);
	const byId = new Map(rows.map((r) => [r.id, r]));

	const team = gaps.flatMap((gap): TodoItem[] => {
		const row = byId.get(gap.projectId);
		if (!row) return [];
		const { budgetByPerson: _, ...shown } = row;
		return [
			{
				id: `team-gap:${row.id}`,
				kind: "team-gap",
				priority: gapPriority(gap.gapSeconds),
				date: null,
				project: shown,
				seconds: gap.gapSeconds,
				people: gap.people,
				usedPct: null,
			},
		];
	});
	const budgets = usages.flatMap((usage): TodoItem[] => {
		const row = byId.get(usage.projectId);
		if (!row) return [];
		const { budgetByPerson, ...shown } = row;
		// The shares of a month are meant to be used up, so only over counts.
		const due = budgetByPerson
			? usage.remainingSeconds < 0
			: usage.usedSeconds * 100 >= usage.budgetSeconds * BUDGET_WARN_PCT;
		if (!due) return [];
		const usedPct = Math.floor((usage.usedSeconds / usage.budgetSeconds) * 100);
		return [
			{
				id: `budget:${row.id}`,
				kind: "budget",
				priority: budgetPriority(usage.remainingSeconds, usedPct),
				date: null,
				project: shown,
				seconds: usage.remainingSeconds,
				people: null,
				usedPct,
			},
		];
	});
	return [
		...team.sort((a, b) => b.seconds - a.seconds),
		...budgets.sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0)),
	];
};

export const todoService = {
	/** The caller's list, the highest priority first. In one priority, their own
	 *  time comes before the projects they manage.
	 *  Hours only, never money. Read-only. */
	mine: async (ctx: Ctx, opts: Opts = {}): Promise<TodoItem[]> => {
		const parts = await Promise.all([
			shortDays(ctx, opts),
			shareGaps(ctx, opts),
			managedProjects(ctx, opts),
		]);
		return parts
			.flat()
			.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
	},
};
