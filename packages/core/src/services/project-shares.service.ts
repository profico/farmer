import { and, eq, inArray, lte } from "drizzle-orm";

import { db } from "../db";
import { user } from "../db/schema/auth";
import { project, projectMember, projectShare } from "../db/schema/domain";
import { orgTimezone } from "../lib/org-time";
import { shareGapSeconds } from "../lib/share-gap";
import { dayKeyInTz, endOfMonthKey, startOfMonthKey } from "../lib/time";
import type {
	ClearProjectShareInput,
	SetProjectShareInput,
} from "../schema/project-shares";
import { diffFields, recordAudit } from "./audit";
import { shownName } from "./claim-name";
import {
	expectedFiguresByUser,
	expectedSecondsByUser,
} from "./compliance.service";
import { ctxAccess } from "./context";
import { assertProjectInOrg, PROJECT_NOT_FOUND_MESSAGE } from "./guards";
import { ledgerByProjectUser } from "./ledger";
import { resetBudgetAlerts } from "./project-budget-alerts";
import type { Ctx } from "./types";

type ShareValue = { month: string; sharePct: number | null; flexible: boolean };

/** The row with the greatest month up to `month`. A flexible row applies to its own month only. */
export const resolveShare = (
	rows: readonly ShareValue[],
	month: string,
): { sharePct: number | null; flexible: boolean } | null => {
	let latest: ShareValue | null = null;
	for (const row of rows) {
		if (row.month <= month && (!latest || row.month > latest.month)) {
			latest = row;
		}
	}
	if (!latest) return null;
	if (latest.flexible && latest.month !== month) {
		return { sharePct: null, flexible: true };
	}
	return { sharePct: latest.sharePct, flexible: latest.flexible };
};

/** The agreed time: the share of Expected. Null when either is unknown. */
export const agreedSecondsOf = (
	expectedSeconds: number | null,
	sharePct: number | null,
): number | null =>
	expectedSeconds == null || sharePct == null
		? null
		: Math.round((expectedSeconds * sharePct) / 100);

/** The agreed seconds of every active person on each project in `month`,
 *  summed. A person with no share, or no hour fund, counts 0. No access
 *  check: the caller decides who may see the sum. One round of queries for
 *  all projects. `onlyUserId` sums the line of that one person. */
export const agreedSecondsByProject = async (
	ctx: Ctx,
	projectIds: string[],
	month: string,
	onlyUserId?: string,
): Promise<Map<string, number>> => {
	const sums = new Map<string, number>();
	if (projectIds.length === 0) return sums;
	const [people, rows] = await Promise.all([
		db
			.select({
				projectId: projectMember.projectId,
				userId: projectMember.userId,
			})
			.from(projectMember)
			.where(
				and(
					eq(projectMember.organizationId, ctx.organizationId),
					inArray(projectMember.projectId, projectIds),
					eq(projectMember.active, true),
					onlyUserId ? eq(projectMember.userId, onlyUserId) : undefined,
				),
			),
		db
			.select({
				projectId: projectShare.projectId,
				userId: projectShare.userId,
				month: projectShare.month,
				sharePct: projectShare.sharePct,
				flexible: projectShare.flexible,
			})
			.from(projectShare)
			.where(
				and(
					eq(projectShare.organizationId, ctx.organizationId),
					inArray(projectShare.projectId, projectIds),
					lte(projectShare.month, month),
				),
			),
	]);
	const byLine = new Map<string, ShareValue[]>();
	for (const r of rows) {
		const key = `${r.projectId}|${r.userId}`;
		byLine.set(key, [...(byLine.get(key) ?? []), r]);
	}
	const [year, monthNumber] = month.split("-").map(Number);
	const expected = await expectedSecondsByUser(
		ctx,
		{ year: year ?? 1970, month: monthNumber ?? 1 },
		[...new Set(people.map((p) => p.userId))],
	);
	for (const p of people) {
		const share = resolveShare(
			byLine.get(`${p.projectId}|${p.userId}`) ?? [],
			month,
		);
		const agreed = agreedSecondsOf(
			expected.get(p.userId) ?? null,
			share?.sharePct ?? null,
		);
		sums.set(p.projectId, (sums.get(p.projectId) ?? 0) + (agreed ?? 0));
	}
	return sums;
};

export type ProjectShareLine = {
	userId: string;
	name: string;
	/** Null when the person is flexible and has no share for this month. */
	sharePct: number | null;
	flexible: boolean;
	/** The person's Expected for the month. Null with no hour fund. */
	expectedSeconds: number | null;
	/** `sharePct` of `expectedSeconds`. Null when either is unknown. */
	agreedSeconds: number | null;
	/** Time the person tracked on this project in the month. */
	trackedSeconds: number;
	/** `sharePct` of Expected through the working days elapsed. Null when unknown. */
	agreedSoFarSeconds: number | null;
	/** Time tracked on this project from the month start through today. */
	trackedSoFarSeconds: number;
};

export type ProjectShareLines = {
	/** yyyy-MM-01 */
	month: string;
	lines: ProjectShareLine[];
};

const shareTarget = (row: { id: string; name: string }) => ({
	type: "project",
	id: row.id,
	label: row.name,
});

const loadProject = async (ctx: Ctx, projectId: string) => {
	const row = await db.query.project.findFirst({
		where: and(
			eq(project.id, projectId),
			eq(project.organizationId, ctx.organizationId),
		),
		columns: { id: true, name: true, budgetByPerson: true },
	});
	if (!row) throw new Error(PROJECT_NOT_FOUND_MESSAGE);
	return row;
};

const assertAssigned = async (ctx: Ctx, projectId: string, userId: string) => {
	const row = await db.query.projectMember.findFirst({
		where: and(
			eq(projectMember.organizationId, ctx.organizationId),
			eq(projectMember.projectId, projectId),
			eq(projectMember.userId, userId),
			eq(projectMember.active, true),
		),
		columns: { id: true },
	});
	if (!row) throw new Error("That person is not assigned to this project");
};

const shareWhere = (
	ctx: Ctx,
	input: { projectId: string; userId: string; month: string },
) =>
	and(
		eq(projectShare.organizationId, ctx.organizationId),
		eq(projectShare.projectId, input.projectId),
		eq(projectShare.userId, input.userId),
		eq(projectShare.month, input.month),
	);

/** A share of this month or earlier changes the budget of the current
 *  month, so its thresholds start over. */
const resetAlertsFor = async (ctx: Ctx, projectId: string, month: string) => {
	const tz = await orgTimezone(ctx.organizationId);
	if (month <= startOfMonthKey(dayKeyInTz(new Date(), tz))) {
		await resetBudgetAlerts(db, projectId);
	}
};

const auditValues = (
	row: { sharePct: number | null; flexible: boolean } | undefined | null,
) => (row ? { sharePct: row.sharePct, flexible: row.flexible } : null);

type LinesInput = {
	projectIds: string[];
	/** yyyy-MM-01 */
	month: string;
	today: string;
	onlyUserId?: string;
};

/** The active people of the projects who have a share in the month. */
const loadSharedPeople = async (
	ctx: Ctx,
	{ projectIds, month, onlyUserId }: LinesInput,
) => {
	const [people, rows] = await Promise.all([
		db
			.select({
				projectId: projectMember.projectId,
				userId: projectMember.userId,
				name: shownName(ctx.organizationId),
			})
			.from(projectMember)
			.innerJoin(user, eq(projectMember.userId, user.id))
			.where(
				and(
					eq(projectMember.organizationId, ctx.organizationId),
					inArray(projectMember.projectId, projectIds),
					eq(projectMember.active, true),
					onlyUserId ? eq(projectMember.userId, onlyUserId) : undefined,
				),
			),
		db
			.select({
				projectId: projectShare.projectId,
				userId: projectShare.userId,
				month: projectShare.month,
				sharePct: projectShare.sharePct,
				flexible: projectShare.flexible,
			})
			.from(projectShare)
			.where(
				and(
					eq(projectShare.organizationId, ctx.organizationId),
					inArray(projectShare.projectId, projectIds),
					onlyUserId ? eq(projectShare.userId, onlyUserId) : undefined,
					lte(projectShare.month, month),
				),
			),
	]);
	return people.flatMap((p) => {
		const share = resolveShare(
			rows.filter((r) => r.projectId === p.projectId && r.userId === p.userId),
			month,
		);
		return share ? [{ ...p, ...share }] : [];
	});
};

/** Expected hours and tracked project time for the month and so far. */
const loadFigures = async (
	ctx: Ctx,
	input: LinesInput & { userIds: string[] },
) => {
	const { projectIds, userIds, month, today } = input;
	const [year, monthNumber] = month.split("-").map(Number);
	const monthEnd = endOfMonthKey(month);
	const trackedIn = (to: string) =>
		ledgerByProjectUser(ctx, { from: month, to }, { projectIds, userIds });
	// Through today only: a recurring block for next week must not close the gap.
	const [expected, tracked, trackedToday] = await Promise.all([
		expectedFiguresByUser(
			ctx,
			{ year: year ?? 1970, month: monthNumber ?? 1 },
			userIds,
			today,
		),
		trackedIn(monthEnd),
		today < monthEnd ? trackedIn(today) : null,
	]);
	return { expected, tracked, trackedSoFar: trackedToday ?? tracked };
};

/** The share lines of many projects in one round of queries, keyed by
 *  projectId. No access check: the caller decides who may see which line. */
const loadShareLines = async (
	ctx: Ctx,
	input: LinesInput,
): Promise<Map<string, ProjectShareLine[]>> => {
	const lines = new Map<string, ProjectShareLine[]>();
	if (input.projectIds.length === 0) return lines;
	const people = await loadSharedPeople(ctx, input);
	if (people.length === 0) return lines;
	const { expected, tracked, trackedSoFar } = await loadFigures(ctx, {
		...input,
		userIds: [...new Set(people.map((p) => p.userId))],
	});
	for (const { projectId, ...p } of people.sort((a, b) =>
		a.name.localeCompare(b.name),
	)) {
		const figures = expected.get(p.userId);
		const expectedSeconds = figures?.month ?? null;
		const line = {
			...p,
			expectedSeconds,
			agreedSeconds: agreedSecondsOf(expectedSeconds, p.sharePct),
			trackedSeconds: tracked.get(projectId)?.get(p.userId) ?? 0,
			agreedSoFarSeconds: agreedSecondsOf(figures?.soFar ?? null, p.sharePct),
			trackedSoFarSeconds: trackedSoFar.get(projectId)?.get(p.userId) ?? 0,
		};
		lines.set(projectId, [...(lines.get(projectId) ?? []), line]);
	}
	return lines;
};

const activeShareProjects = (ctx: Ctx) =>
	db
		.select({
			id: project.id,
			name: project.name,
			code: project.code,
			icon: project.icon,
		})
		.from(project)
		.where(
			and(
				eq(project.organizationId, ctx.organizationId),
				eq(project.budgetByPerson, true),
				eq(project.status, "active"),
			),
		);

const thisMonth = async (ctx: Ctx, now: Date | undefined) => {
	const tz = await orgTimezone(ctx.organizationId);
	const today = dayKeyInTz(now ?? new Date(), tz);
	return { today, month: startOfMonthKey(today) };
};

export type PersonShareGap = {
	projectId: string;
	name: string;
	code: string | null;
	icon: string | null;
	sharePct: number | null;
	agreedSoFarSeconds: number;
	gapSeconds: number;
};

/** The share gaps of this month by person, the largest first. No access
 *  check. `onlyUserId` reads one person. */
export const shareGapsByUser = async (
	ctx: Ctx,
	opts: { now?: Date; onlyUserId?: string } = {},
): Promise<Map<string, PersonShareGap[]>> => {
	const [projects, period] = await Promise.all([
		activeShareProjects(ctx),
		thisMonth(ctx, opts.now),
	]);
	const lines = await loadShareLines(ctx, {
		...period,
		projectIds: projects.map((p) => p.id),
		onlyUserId: opts.onlyUserId,
	});
	const gaps = new Map<string, PersonShareGap[]>();
	for (const { id: projectId, ...p } of projects) {
		for (const line of lines.get(projectId) ?? []) {
			const { agreedSoFarSeconds, sharePct } = line;
			const gapSeconds = shareGapSeconds(line);
			if (gapSeconds == null || agreedSoFarSeconds == null) continue;
			const gap = { projectId, ...p, sharePct, agreedSoFarSeconds, gapSeconds };
			gaps.set(line.userId, [...(gaps.get(line.userId) ?? []), gap]);
		}
	}
	for (const own of gaps.values()) {
		own.sort((a, b) => b.gapSeconds - a.gapSeconds);
	}
	return gaps;
};

export const projectSharesService = {
	/** PM or Admin. The person must be assigned to the project. */
	set: async (ctx: Ctx, input: SetProjectShareInput): Promise<void> => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(input.projectId);
		const row = await loadProject(ctx, input.projectId);
		if (!row.budgetByPerson) {
			throw new Error(
				"Turn on allocation by share in the project settings first",
			);
		}
		await assertAssigned(ctx, input.projectId, input.userId);

		const before = await db.query.projectShare.findFirst({
			where: shareWhere(ctx, input),
		});
		const values = { sharePct: input.sharePct, flexible: input.flexible };
		await db
			.insert(projectShare)
			.values({
				organizationId: ctx.organizationId,
				projectId: input.projectId,
				userId: input.userId,
				month: input.month,
				...values,
			})
			.onConflictDoUpdate({
				target: [
					projectShare.projectId,
					projectShare.userId,
					projectShare.month,
				],
				set: { ...values, updatedAt: new Date() },
			});
		const changes = diffFields(auditValues(before), values, [
			"sharePct",
			"flexible",
		]);
		if (changes) {
			await resetAlertsFor(ctx, input.projectId, input.month);
			await recordAudit(ctx, {
				kind: "project.share_set",
				target: shareTarget(row),
				subjectUserId: input.userId,
				changes,
				details: { month: input.month },
			});
		}
	},

	/** Delete the row of one month. Same access as `set`. */
	clear: async (ctx: Ctx, input: ClearProjectShareInput): Promise<void> => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(input.projectId);
		const row = await loadProject(ctx, input.projectId);
		const [removed] = await db
			.delete(projectShare)
			.where(shareWhere(ctx, input))
			.returning({
				sharePct: projectShare.sharePct,
				flexible: projectShare.flexible,
			});
		if (!removed) return;
		await resetAlertsFor(ctx, input.projectId, input.month);
		await recordAudit(ctx, {
			kind: "project.share_cleared",
			target: shareTarget(row),
			subjectUserId: input.userId,
			changes: diffFields(auditValues(removed), null, ["sharePct", "flexible"]),
			details: { month: input.month },
		});
	},

	/** Admin and PM see every line, anyone else their own. `ownOnly` asks for
	 *  the caller's line alone. Null without lines. No money. */
	lines: async (
		ctx: Ctx,
		projectId: string,
		opts: { month?: string; now?: Date; ownOnly?: boolean } = {},
	): Promise<ProjectShareLines | null> => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
		const row = await loadProject(ctx, projectId);
		if (!row.budgetByPerson) return null;

		const period = await thisMonth(ctx, opts.now);
		const month = opts.month ?? period.month;
		const everyone = !opts.ownOnly && access.canManageProject(projectId);
		const lines = await loadShareLines(ctx, {
			projectIds: [projectId],
			month,
			today: period.today,
			onlyUserId: everyone ? undefined : ctx.userId,
		});
		return { month, lines: lines.get(projectId) ?? [] };
	},

	/** The caller's own lines with a gap this month, on every project with
	 *  shares. Feeds Home. */
	myGaps: async (
		ctx: Ctx,
		opts: { now?: Date } = {},
	): Promise<PersonShareGap[]> => {
		const gaps = await shareGapsByUser(ctx, {
			now: opts.now,
			onlyUserId: ctx.userId,
		});
		return gaps.get(ctx.userId) ?? [];
	},

	/** The gap of each active project with shares, this month: the whole team
	 *  for a PM, the caller's own line for anyone else. Feeds the Projects list.
	 *  `othersOnly` leaves the caller out. */
	gapsByProject: async (
		ctx: Ctx,
		opts: { now?: Date; othersOnly?: boolean } = {},
	): Promise<
		{ projectId: string; people: number; gapSeconds: number; own: boolean }[]
	> => {
		const access = await ctxAccess(ctx);
		const [projects, period] = await Promise.all([
			activeShareProjects(ctx),
			thisMonth(ctx, opts.now),
		]);
		const ids = projects.map((p) => p.id).filter((id) => access.canTrackOn(id));
		const lines = await loadShareLines(ctx, { ...period, projectIds: ids });
		return ids.flatMap((projectId) => {
			const own = !access.canManageProject(projectId);
			const short = (lines.get(projectId) ?? []).flatMap((line) => {
				if (own && line.userId !== ctx.userId) return [];
				if (opts.othersOnly && line.userId === ctx.userId) return [];
				const gap = shareGapSeconds(line);
				return gap == null ? [] : [gap];
			});
			return short.length === 0
				? []
				: [
						{
							projectId,
							people: short.length,
							gapSeconds: short.reduce((sum, gap) => sum + gap, 0),
							own,
						},
					];
		});
	},

	/** The rows up to `month`, for the share control. Same access as `set`. */
	rows: async (ctx: Ctx, projectId: string, month: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(projectId);
		await assertProjectInOrg(ctx, projectId);
		const rows = await db
			.select({
				userId: projectShare.userId,
				month: projectShare.month,
				sharePct: projectShare.sharePct,
				flexible: projectShare.flexible,
			})
			.from(projectShare)
			.where(
				and(
					eq(projectShare.organizationId, ctx.organizationId),
					eq(projectShare.projectId, projectId),
					lte(projectShare.month, month),
				),
			);
		const byUser = new Map<string, ShareValue[]>();
		for (const r of rows) {
			byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r]);
		}
		return [...byUser].map(([userId, own]) => {
			const share = resolveShare(own, month);
			return {
				userId,
				sharePct: share?.sharePct ?? null,
				flexible: share?.flexible ?? false,
				// Lets the control offer Clear.
				own: own.some((r) => r.month === month),
			};
		});
	},
};
