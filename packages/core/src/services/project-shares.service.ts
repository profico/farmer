import { and, eq, lte } from "drizzle-orm";

import { db } from "../db";
import { user } from "../db/schema/auth";
import { project, projectMember, projectShare } from "../db/schema/domain";
import { orgTimezone } from "../lib/org-time";
import { dayKeyInTz, endOfMonthKey, startOfMonthKey } from "../lib/time";
import type {
	ClearProjectShareInput,
	SetProjectShareInput,
} from "../schema/project-shares";
import { diffFields, recordAudit } from "./audit";
import { shownName } from "./claim-name";
import { expectedSecondsByUser } from "./compliance.service";
import { ctxAccess } from "./context";
import { assertProjectInOrg, PROJECT_NOT_FOUND_MESSAGE } from "./guards";
import { ledgerByUser } from "./ledger";
import type { Ctx } from "./types";

type ShareValue = { month: string; sharePct: number | null; flexible: boolean };

/** What a person's rows say about one month: the row with the greatest month
 *  up to it. A fixed share carries forward. A flexible row answers only its own
 *  month, so a later month has no share until a row is typed for it. Null: no
 *  row applies. */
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

const auditValues = (
	row: { sharePct: number | null; flexible: boolean } | undefined | null,
) => (row ? { sharePct: row.sharePct, flexible: row.flexible } : null);

export const projectSharesService = {
	/** Set the share of one person from `month` on. PM of the project and Admin.
	 *  The person must be assigned to it. */
	set: async (ctx: Ctx, input: SetProjectShareInput): Promise<void> => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(input.projectId);
		const row = await loadProject(ctx, input.projectId);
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
			await recordAudit(ctx, {
				kind: "project.share_set",
				target: shareTarget(row),
				subjectUserId: input.userId,
				changes,
				details: { month: input.month },
			});
		}
	},

	/** Delete the row of one month. The earlier row then applies again. Same
	 *  access as `set`. */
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
		await recordAudit(ctx, {
			kind: "project.share_cleared",
			target: shareTarget(row),
			subjectUserId: input.userId,
			changes: diffFields(auditValues(removed), null, ["sharePct", "flexible"]),
			details: { month: input.month },
		});
	},

	/** One line for each person of the project who has a share, for one month
	 *  (default: this month in the organization's zone). Null when the project
	 *  has no lines for each person. Admin and PM see every line. Any other
	 *  person who may track on the project sees their own line only. There is
	 *  no money in a line. */
	lines: async (
		ctx: Ctx,
		projectId: string,
		opts: { month?: string; now?: Date } = {},
	): Promise<ProjectShareLines | null> => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
		const row = await loadProject(ctx, projectId);
		if (!row.budgetByPerson) return null;

		const tz = await orgTimezone(ctx.organizationId);
		const month =
			opts.month ?? startOfMonthKey(dayKeyInTz(opts.now ?? new Date(), tz));
		const everyone = access.canManageProject(projectId);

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

		const userIds = resolved.map((p) => p.userId);
		const [year, monthNumber] = month.split("-").map(Number);
		const [expected, tracked] = await Promise.all([
			expectedSecondsByUser(
				ctx,
				{ year: year ?? 1970, month: monthNumber ?? 1 },
				userIds,
			),
			ledgerByUser(ctx, { from: month, to: endOfMonthKey(month) }, "project", {
				projectId,
				userIds,
			}),
		]);

		return {
			month,
			lines: resolved
				.map((p) => {
					const expectedSeconds = expected.get(p.userId) ?? null;
					return {
						userId: p.userId,
						name: p.name,
						sharePct: p.sharePct,
						flexible: p.flexible,
						expectedSeconds,
						agreedSeconds: agreedSecondsOf(expectedSeconds, p.sharePct),
						trackedSeconds: tracked.get(p.userId) ?? 0,
					};
				})
				.sort((a, b) => a.name.localeCompare(b.name)),
		};
	},

	/** The rows of one project from `month` back, for the share control. Same
	 *  access as `set`. */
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
				// Whether the row of this very month exists, so the control can offer Clear.
				own: own.some((r) => r.month === month),
			};
		});
	},
};
