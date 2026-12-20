import { and, asc, eq, max } from "drizzle-orm";

import { db } from "../db";
import { project, projectMember, timeEntry } from "../db/schema/domain";
import { dayKeyInTz, endOfMonthKey, startOfMonthKey } from "../lib/time";
import { ctxAccess, ctxTimezone } from "./context";
import { PROJECT_NOT_FOUND_MESSAGE } from "./guards";
import { ledgerTotal } from "./ledger";
import {
	type BudgetUsage,
	projectBudgetsService,
} from "./project-budgets.service";
import type { Ctx } from "./types";

const ROLE_ORDER = { pm: 0, team_lead: 1, member: 2 } as const;

export type ProjectCard = {
	/** Null when the project has no hours budget, or the caller may not track
	 *  on it (a Team Lead who sees it through their people). */
	budget: BudgetUsage | null;
	/** The caller's own hours on the project this month. */
	yourMonthSeconds: number;
	/** The caller's last entry on the project, ever. */
	yourLastEntry: string | null;
	/** The active assignments, PMs first. Null unless the caller may see the
	 *  project's people (`canViewProjectEntries`). */
	team: { userId: string; role: "pm" | "team_lead" | "member" }[] | null;
};

/** The hover card of a project. Each part checks its own access, so a caller
 *  who sees the project in a report gets the parts they may see. */
export const projectCardService = {
	get: async (
		ctx: Ctx,
		projectId: string,
		opts: { now?: Date } = {},
	): Promise<ProjectCard> => {
		const found = await db.query.project.findFirst({
			columns: { id: true },
			where: and(
				eq(project.id, projectId),
				eq(project.organizationId, ctx.organizationId),
			),
		});
		if (!found) throw new Error(PROJECT_NOT_FOUND_MESSAGE);

		const [access, tz] = await Promise.all([ctxAccess(ctx), ctxTimezone(ctx)]);
		const today = dayKeyInTz(opts.now ?? new Date(), tz);
		const mine = { projectId, userId: ctx.userId };
		const [budget, yourMonthSeconds, [last], team] = await Promise.all([
			access.canTrackOn(projectId)
				? projectBudgetsService.usage(ctx, projectId, opts)
				: null,
			ledgerTotal(
				ctx,
				{ from: startOfMonthKey(today), to: endOfMonthKey(today) },
				"project",
				mine,
			),
			db
				.select({ date: max(timeEntry.date) })
				.from(timeEntry)
				.where(
					and(
						eq(timeEntry.organizationId, ctx.organizationId),
						eq(timeEntry.projectId, projectId),
						eq(timeEntry.userId, ctx.userId),
					),
				),
			access.canViewProjectEntries(projectId)
				? db
						.select({ userId: projectMember.userId, role: projectMember.role })
						.from(projectMember)
						.where(
							and(
								eq(projectMember.organizationId, ctx.organizationId),
								eq(projectMember.projectId, projectId),
								eq(projectMember.active, true),
							),
						)
						.orderBy(asc(projectMember.userId))
				: null,
		]);
		return {
			budget,
			yourMonthSeconds,
			yourLastEntry: last?.date ?? null,
			team:
				team?.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]) ?? null,
		};
	},
};
