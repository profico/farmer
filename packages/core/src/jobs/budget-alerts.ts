import { and, eq, gt, inArray, isNotNull, notInArray, or } from "drizzle-orm";

import { db } from "../db";
import { organization } from "../db/schema/auth";
import { project, projectMember } from "../db/schema/domain";
import { projectBudgetAlert } from "../db/schema/notifications";
import { memberProfile, teamLeadPerson } from "../db/schema/people";
import { loggableError } from "../lib/loggable-error";
import { formatDurationShort } from "../lib/time";
import { notify } from "../services/notify";
import {
	type BudgetUsage,
	computeBudgetUsage,
} from "../services/project-budgets.service";
import type { Ctx } from "../services/types";
import { reportJobFailure } from "./job-failures";

export type BudgetAlertSummary = {
	projects: number;
	alerts: number;
	recipients: number;
	failed: number;
};

const THRESHOLDS = [80, 100] as const;

/** An archived person gets no notice, so they do not count as a PM. */
const archivedIn = (organizationId: string) =>
	db
		.select({ userId: memberProfile.userId })
		.from(memberProfile)
		.where(
			and(
				eq(memberProfile.organizationId, organizationId),
				isNotNull(memberProfile.archivedAt),
			),
		);

/** The active PMs of a project. A `team_lead` assignment counts when the person
 *  has a people list, because `Access.heldAs` holds the project as PM then. */
const projectManagers = async (
	organizationId: string,
	projectId: string,
): Promise<string[]> => {
	const rows = await db
		.select({ userId: projectMember.userId, role: projectMember.role })
		.from(projectMember)
		.where(
			and(
				eq(projectMember.organizationId, organizationId),
				eq(projectMember.projectId, projectId),
				eq(projectMember.active, true),
				inArray(projectMember.role, ["pm", "team_lead"]),
				notInArray(projectMember.userId, archivedIn(organizationId)),
			),
		);
	const leads = rows.filter((r) => r.role === "team_lead").map((r) => r.userId);
	const listHolders =
		leads.length === 0
			? []
			: await db
					.selectDistinct({ userId: teamLeadPerson.leadUserId })
					.from(teamLeadPerson)
					.where(
						and(
							eq(teamLeadPerson.organizationId, organizationId),
							inArray(teamLeadPerson.leadUserId, leads),
						),
					);
	const holding = new Set(listHolders.map((r) => r.userId));
	return rows
		.filter((r) => r.role === "pm" || holding.has(r.userId))
		.map((r) => r.userId);
};

/** Claims every crossed threshold of this window and returns the highest one
 *  that was not claimed before, or null. Claiming before the send means a crash
 *  costs one message and not a repeat on each tick. */
const claimThreshold = async (
	ctx: Ctx,
	usage: BudgetUsage,
): Promise<number | null> => {
	const crossed = THRESHOLDS.filter(
		(t) => usage.usedSeconds * 100 >= usage.budgetSeconds * t,
	);
	if (crossed.length === 0) return null;
	const claimed = await db
		.insert(projectBudgetAlert)
		.values(
			crossed.map((threshold) => ({
				organizationId: ctx.organizationId,
				projectId: usage.projectId,
				threshold,
				windowStart: usage.window.from,
			})),
		)
		.onConflictDoNothing()
		.returning({ threshold: projectBudgetAlert.threshold });
	// One message per tick: a project that lands on 100% says "over budget" and
	// sends no 80% note beside it.
	return claimed.length === 0
		? null
		: Math.max(...claimed.map((c) => c.threshold));
};

const messageFor = (name: string, usage: BudgetUsage, threshold: number) => {
	const used = `${formatDurationShort(usage.usedSeconds)} of ${formatDurationShort(usage.budgetSeconds)} used`;
	if (threshold >= 100) {
		const over = formatDurationShort(Math.max(0, -usage.remainingSeconds));
		return {
			title: `${name} used its hours budget`,
			body: `${used}, ${over} over.`,
		};
	}
	return {
		title: `${name} used 80% of its hours budget`,
		body: `${used}, ${formatDurationShort(usage.remainingSeconds)} left.`,
	};
};

// A budgeted project that crosses 80% and then 100% of its hours budget in the
// current budget window tells its PMs, once for each window. The claim row is
// the dedupe, keyed by the first day of the window, so a monthly budget alerts
// again in the next month.
export const runBudgetAlertsOnce = async (
	opts: { now?: Date } = {},
): Promise<BudgetAlertSummary> => {
	const now = opts.now ?? new Date();
	const rows = await db
		.select({ project, orgSlug: organization.slug })
		.from(project)
		.innerJoin(organization, eq(organization.id, project.organizationId))
		.where(
			and(
				eq(project.status, "active"),
				or(eq(project.budgetByPerson, true), gt(project.budgetSeconds, 0)),
			),
		);

	const summary: BudgetAlertSummary = {
		projects: rows.length,
		alerts: 0,
		recipients: 0,
		failed: 0,
	};
	const byOrg = new Map<string, typeof rows>();
	for (const row of rows) {
		const id = row.project.organizationId;
		byOrg.set(id, [...(byOrg.get(id) ?? []), row]);
	}
	for (const [organizationId, orgRows] of byOrg) {
		try {
			const done = await alertOrganization(organizationId, orgRows, now);
			summary.alerts += done.alerts;
			summary.recipients += done.recipients;
		} catch (error) {
			summary.failed += 1;
			console.error(
				"[budget-alerts] failed for an organization",
				loggableError(error),
			);
			reportJobFailure({ job: "budget-alerts", error, organizationId });
		}
	}
	return summary;
};

const alertOrganization = async (
	organizationId: string,
	orgRows: { project: typeof project.$inferSelect; orgSlug: string }[],
	now: Date,
) => {
	const ctx: Ctx = { organizationId, userId: "" };
	const found = new Map(orgRows.map((r) => [r.project.id, r]));
	const usages = await computeBudgetUsage(
		ctx,
		orgRows.map((r) => r.project),
		{ now, showMoney: () => false },
	);
	let alerts = 0;
	let recipients = 0;
	for (const usage of usages) {
		const row = found.get(usage.projectId);
		if (!row) continue;
		// No PM yet: leave the threshold unclaimed so a later PM still gets it.
		const managers = await projectManagers(organizationId, usage.projectId);
		if (managers.length === 0) continue;
		const threshold = await claimThreshold(ctx, usage);
		if (threshold === null) continue;
		alerts += 1;
		const { title, body } = messageFor(row.project.name, usage, threshold);
		for (const userId of managers) {
			recipients += 1;
			await notify(
				{ organizationId, userId },
				{
					kind: "budget-alert",
					title,
					body,
					url: `/${row.orgSlug}/projects/${usage.projectId}`,
					tag: `budget-alert-${usage.projectId}`,
					linkLabel: "Open project",
				},
			);
		}
	}
	return { alerts, recipients };
};
