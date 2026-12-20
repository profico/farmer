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
import { ledgerByUser } from "./ledger";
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

/** Expected hours and tracked project time for the month and so far. */
const loadFigures = async (
	ctx: Ctx,
	input: { projectId: string; userIds: string[]; month: string; today: string },
) => {
	const { projectId, userIds, month, today } = input;
	const [year, monthNumber] = month.split("-").map(Number);
	const monthEnd = endOfMonthKey(month);
	const trackedIn = (to: string) =>
		ledgerByUser(ctx, { from: month, to }, "project", { projectId, userIds });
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

		const tz = await orgTimezone(ctx.organizationId);
		const month =
			opts.month ?? startOfMonthKey(dayKeyInTz(opts.now ?? new Date(), tz));
		const everyone = !opts.ownOnly && access.canManageProject(projectId);

		const people = await db
			.select({
				userId: projectMember.userId,
				name: shownName(ctx.organizationId),
			})
			.from(projectMember)
			.innerJoin(user, eq(projectMember.userId, user.id))
			.where(
				and(
					eq(projectMember.organizationId, ctx.organizationId),
					eq(projectMember.projectId, projectId),
					eq(projectMember.active, true),
					everyone ? undefined : eq(projectMember.userId, ctx.userId),
				),
			);
		if (people.length === 0) return { month, lines: [] };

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
		const resolved = people.flatMap((p) => {
			const share = resolveShare(
				rows.filter((r) => r.userId === p.userId),
				month,
			);
			return share ? [{ ...p, ...share }] : [];
		});
		if (resolved.length === 0) return { month, lines: [] };

		const { expected, tracked, trackedSoFar } = await loadFigures(ctx, {
			projectId,
			userIds: resolved.map((p) => p.userId),
			month,
			today: dayKeyInTz(opts.now ?? new Date(), tz),
		});

		return {
			month,
			lines: resolved
				.map((p) => {
					const figures = expected.get(p.userId);
					const expectedSeconds = figures?.month ?? null;
					return {
						userId: p.userId,
						name: p.name,
						sharePct: p.sharePct,
						flexible: p.flexible,
						expectedSeconds,
						agreedSeconds: agreedSecondsOf(expectedSeconds, p.sharePct),
						trackedSeconds: tracked.get(p.userId) ?? 0,
						agreedSoFarSeconds: agreedSecondsOf(
							figures?.soFar ?? null,
							p.sharePct,
						),
						trackedSoFarSeconds: trackedSoFar.get(p.userId) ?? 0,
					};
				})
				.sort((a, b) => a.name.localeCompare(b.name)),
		};
	},

	/** The caller's own lines with a gap this month, on every project with
	 *  shares. Feeds Home. */
	myGaps: async (
		ctx: Ctx,
		opts: { now?: Date } = {},
	): Promise<
		{
			projectId: string;
			name: string;
			code: string | null;
			icon: string | null;
			sharePct: number | null;
			agreedSoFarSeconds: number;
			gapSeconds: number;
		}[]
	> => {
		const projects = await db
			.select({
				id: project.id,
				name: project.name,
				code: project.code,
				icon: project.icon,
			})
			.from(project)
			.innerJoin(projectMember, eq(projectMember.projectId, project.id))
			.where(
				and(
					eq(project.organizationId, ctx.organizationId),
					eq(project.budgetByPerson, true),
					eq(project.status, "active"),
					eq(projectMember.userId, ctx.userId),
					eq(projectMember.active, true),
				),
			);
		// shortcut: one round of queries for each project; a person has few
		// projects with shares. Batch it if Home gets slow.
		const gaps = await Promise.all(
			projects.map(async (p) => {
				const result = await projectSharesService.lines(ctx, p.id, {
					now: opts.now,
					ownOnly: true,
				});
				const own = result?.lines[0];
				const gapSeconds = own ? shareGapSeconds(own) : null;
				return own?.agreedSoFarSeconds == null || gapSeconds == null
					? []
					: [
							{
								projectId: p.id,
								name: p.name,
								code: p.code,
								icon: p.icon,
								sharePct: own.sharePct,
								agreedSoFarSeconds: own.agreedSoFarSeconds,
								gapSeconds,
							},
						];
			}),
		);
		return gaps.flat().sort((a, b) => b.gapSeconds - a.gapSeconds);
	},

	/** The gap of each active project with shares, this month: the whole team
	 *  for a PM, the caller's own line for anyone else. Feeds the Projects list. */
	gapsByProject: async (
		ctx: Ctx,
		opts: { now?: Date } = {},
	): Promise<
		{ projectId: string; people: number; gapSeconds: number; own: boolean }[]
	> => {
		const access = await ctxAccess(ctx);
		const projects = await db
			.select({ id: project.id })
			.from(project)
			.where(
				and(
					eq(project.organizationId, ctx.organizationId),
					eq(project.budgetByPerson, true),
					eq(project.status, "active"),
				),
			);
		// shortcut: one round of queries for each project with shares; an
		// organization has few. Batch it if the Projects list gets slow.
		const gaps = await Promise.all(
			projects
				.filter((p) => access.canTrackOn(p.id))
				.map(async (p) => {
					const result = await projectSharesService.lines(ctx, p.id, {
						now: opts.now,
					});
					const short = (result?.lines ?? []).flatMap((line) => {
						const gap = shareGapSeconds(line);
						return gap == null ? [] : [gap];
					});
					return short.length === 0
						? []
						: [
								{
									projectId: p.id,
									people: short.length,
									gapSeconds: short.reduce((sum, gap) => sum + gap, 0),
									own: !access.canManageProject(p.id),
								},
							];
				}),
		);
		return gaps.flat();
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
