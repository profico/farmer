import {
	and,
	asc,
	countDistinct,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	lte,
	sql,
} from "drizzle-orm";

import { db } from "../db";
import { member, user } from "../db/schema/auth";
import { client, project, projectMember, timeEntry } from "../db/schema/domain";
import { memberProfile } from "../db/schema/people";
import { orgTimezone } from "../lib/org-time";
import { PROJECT_TYPE_PRESETS } from "../lib/project-presets";
import { dayKeyInTz, endOfMonthKey, startOfMonthKey } from "../lib/time";
import type {
	AssignProjectMemberInput,
	CreateProjectInput,
	RemoveProjectMemberInput,
	UpdateProjectInput,
} from "../schema/projects";
import { AccessError, type Access, accessService } from "./access.service";
import { diffFields, recordAudit } from "./audit";
import { shownEmail, shownName } from "./claim-name";
import { ctxAccess, invalidateCtxAccess } from "./context";
import { emitEvent, projectWebhookPayload } from "./events";
import {
	assertProjectInOrg,
	assertUserInOrg,
	PROJECT_NOT_FOUND_MESSAGE,
} from "./guards";
import { membersService } from "./members.service";
import { resetBudgetAlerts } from "./project-budget-alerts";
import { tasksService } from "./tasks.service";
import type { Ctx } from "./types";
import { assertOwnUpload } from "./uploads.service";

/** The columns of a project the audit log compares. */
const AUDITED_PROJECT_FIELDS = [
	"name",
	"clientId",
	"code",
	"type",
	"icon",
	"openToOrg",
	"budgetSeconds",
	"budgetCadence",
	"budgetByPerson",
	"startDate",
	"deliveryDate",
	"budgetAmount",
	"hourlyPrice",
] as const;

/** A patch can send one date only, so the order is checked on the merged row. */
const assertDeliveryAfterStart = (
	startDate: string | null | undefined,
	deliveryDate: string | null | undefined,
) => {
	if (startDate && deliveryDate && deliveryDate < startDate) {
		throw new Error("The delivery date cannot be before the start date");
	}
};

/** The shares set the hours of a budget for each person. Typed hours would
 *  be dropped without a word. */
const assertNoTypedHours = (
	byPerson: boolean,
	budgetHours: number | null | undefined,
) => {
	if (byPerson && budgetHours != null) {
		throw new Error("Turn off the budget for each person to set budget hours");
	}
};

const projectTarget = (row: { id: string; name: string }) => ({
	type: "project",
	id: row.id,
	label: row.name,
});

/** Archive and restore share one write, so they share one recording. */
const setProjectStatus = async (
	ctx: Ctx,
	projectId: string,
	status: "active" | "archived",
) => {
	const [row] = await db
		.update(project)
		.set({ status, updatedAt: new Date() })
		.where(
			and(
				eq(project.id, projectId),
				eq(project.organizationId, ctx.organizationId),
			),
		)
		.returning({ id: project.id, name: project.name });
	if (!row) return;
	await recordAudit(ctx, {
		kind: status === "archived" ? "project.archived" : "project.restored",
		target: projectTarget(row),
	});
};

export type ProjectMemberRow = {
	userId: string;
	name: string;
	email: string;
	role: "member" | "team_lead" | "pm";
	active: boolean;
	/** Everything they ever logged on the project, and when they last did. */
	allTimeSeconds: number;
	lastEntry: string | null;
};

export type ProjectStats = {
	monthlyTotalSeconds: number;
	allTimeSeconds: number;
	contributors: { id: string; name: string }[];
	contributorCount: number;
};

/** The strip at the top of a project's page: the whole of its history in five
 *  numbers, whatever period the table below is set to. */
export type ProjectOverview = {
	allTimeSeconds: number;
	entryCount: number;
	/** Distinct people who ever logged on it — not the roster. */
	peopleCount: number;
	firstEntry: string | null;
	lastEntry: string | null;
	overtimeSeconds: number;
	monthSeconds: number;
	monthPeople: number;
};

const emptyStats = (): ProjectStats => ({
	monthlyTotalSeconds: 0,
	allTimeSeconds: 0,
	contributors: [],
	contributorCount: 0,
});

const SUM_SECONDS = sql<string>`coalesce(sum(${timeEntry.durationSeconds}), 0)`;

const MAX_CONTRIBUTORS_SHOWN = 5;

const currentMonthKeysForOrg = async (organizationId: string) => {
	const tz = await orgTimezone(organizationId);
	const todayKey = dayKeyInTz(new Date(), tz);
	return { from: startOfMonthKey(todayKey), to: endOfMonthKey(todayKey) };
};

/** `ownOnly` narrows every figure to the caller's own entries and leaves the
 *  contributors empty — what a plain Member may know about a project. */
const loadProjectStats = async (
	ctx: Ctx,
	projectIds: string[],
	{ ownOnly }: { ownOnly: boolean },
): Promise<Map<string, ProjectStats>> => {
	const stats = new Map<string, ProjectStats>();
	if (projectIds.length === 0) return stats;
	for (const id of projectIds) stats.set(id, emptyStats());

	const { from, to } = await currentMonthKeysForOrg(ctx.organizationId);

	const onProjects = and(
		eq(timeEntry.organizationId, ctx.organizationId),
		inArray(timeEntry.projectId, projectIds),
		ownOnly ? eq(timeEntry.userId, ctx.userId) : undefined,
	);

	const [totals, allTime, memberRows] = await Promise.all([
		db
			.select({
				projectId: timeEntry.projectId,
				totalSeconds: SUM_SECONDS,
			})
			.from(timeEntry)
			.where(
				and(
					onProjects,
					sql`${timeEntry.date} >= ${from}`,
					sql`${timeEntry.date} <= ${to}`,
				),
			)
			.groupBy(timeEntry.projectId),
		db
			.select({
				projectId: timeEntry.projectId,
				totalSeconds: SUM_SECONDS,
			})
			.from(timeEntry)
			.where(onProjects)
			.groupBy(timeEntry.projectId),
		ownOnly
			? []
			: db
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
						),
					)
					.orderBy(shownName(ctx.organizationId)),
	]);

	for (const row of totals) {
		if (!row.projectId) continue;
		const entry = stats.get(row.projectId);
		if (entry) entry.monthlyTotalSeconds = Number(row.totalSeconds);
	}
	for (const row of allTime) {
		if (!row.projectId) continue;
		const entry = stats.get(row.projectId);
		if (entry) entry.allTimeSeconds = Number(row.totalSeconds);
	}

	const byProject = new Map<string, { id: string; name: string }[]>();
	for (const row of memberRows) {
		const list = byProject.get(row.projectId) ?? [];
		list.push({ id: row.userId, name: row.name });
		byProject.set(row.projectId, list);
	}
	for (const [projectId, contributors] of byProject) {
		const entry = stats.get(projectId);
		if (!entry) continue;
		entry.contributorCount = contributors.length;
		entry.contributors = contributors.slice(0, MAX_CONTRIBUTORS_SHOWN);
	}

	return stats;
};

// The two money fields are PM/Admin-visible only, so they are stripped from the
// payload for anyone else rather than merely hidden in the UI — a non-PM never
// receives them over the wire. The hours budget is not money: members see it.
const redactMoney = <
	T extends {
		id: string;
		budgetSeconds: number | null;
		budgetAmount: string | null;
		hourlyPrice: string | null;
	},
>(
	row: T,
	access: Access,
): T => {
	if (access.canViewProjectMoney(row.id)) return row;
	return { ...row, budgetAmount: null, hourlyPrice: null };
};

const enrichedProjects = async (
	ctx: Ctx,
	access: Access,
	projectIds?: string[],
) => {
	if (projectIds && projectIds.length === 0) return [];
	const projects = await db.query.project.findMany({
		where: projectIds
			? and(
					eq(project.organizationId, ctx.organizationId),
					inArray(project.id, projectIds),
				)
			: eq(project.organizationId, ctx.organizationId),
		with: { client: true },
		orderBy: desc(project.createdAt),
	});

	// Project-level statistics are a Team Lead capability, so they are computed
	// only for the projects that will be allowed to carry them. This is the same
	// rule `redactMoney` applies one field-set over, and it is the §4 line "a
	// Member sees nothing at project level — not even the project's total hours".
	// The one exception is the budget meter, which shows the project's used and
	// left hours and no money (project-budgets.service.ts).
	// A plain Member's row is summed from their own entries alone, which they
	// already see everywhere else, rather than from the project's real hours
	// blanked out afterwards — so the project total is never read, never
	// serialized and never one refactor away from being sent.
	const ids = projects.map((p) => p.id);
	const visible = (id: string) => access.canViewProjectEntries(id);
	const [projectStats, ownStats] = await Promise.all([
		loadProjectStats(ctx, ids.filter(visible), { ownOnly: false }),
		loadProjectStats(
			ctx,
			ids.filter((id) => !visible(id)),
			{ ownOnly: true },
		),
	]);

	return projects.map((p) => ({
		...redactMoney(p, access),
		// Held-as, not the assignment row: a Team Lead on the project is a PM
		// here, and the screen gates its tabs on this.
		myRole: access.heldAs(p.id),
		/** Whose hours the figures sum: the whole project's, or the caller's own. */
		statsScope: visible(p.id) ? ("project" as const) : ("own" as const),
		...(projectStats.get(p.id) ?? ownStats.get(p.id) ?? emptyStats()),
	}));
};

export const projectsService = {
	/** The projects screen: every project in the org for an Admin, otherwise
	 *  strictly the caller's own assignments.
	 *
	 *  This used to be unscoped for everyone. Its docstring said "Admin-facing"
	 *  and the only thing it resolved `Access` for was redacting the two money
	 *  fields, but nothing asserted the adjective — `orgMiddleware` was the whole
	 *  gate, so any member could enumerate every project in the organization,
	 *  with its client and its month's hours, both through this and through
	 *  `GET /api/v1/projects`. §4 is explicit that a Member sees nothing at
	 *  project level, so the scope belongs here rather than in the sentence.
	 *
	 *  Kept distinct from `listMine` even though the two now agree for most
	 *  callers: this one answers "what may I look at", `listMine` answers "what
	 *  may I log time against", and an Admin is unscoped for the first and (via
	 *  `canTrackOn`) unscoped for the second for a different reason. */
	list: async (ctx: Ctx) => {
		const access = await ctxAccess(ctx);
		const scope = access.scopeFor("member");
		return enrichedProjects(ctx, access, scope ?? undefined);
	},

	/** Projects the caller may log time against: everything for admins, otherwise
	 *  strictly their assignments. Feeds the time-entry picker, which is why the
	 *  assignment gate exists at all — short dropdowns and clean data. */
	listMine: async (ctx: Ctx) => {
		const access = await ctxAccess(ctx);
		const scope = access.scopeFor("member");
		return enrichedProjects(ctx, access, scope ?? undefined);
	},

	/** One project, on the same scope as `list`: Admin, an assignment, or a
	 *  project open to the organization. It used to run no check at all, so a
	 *  member could name any project and read its name, code and client — the
	 *  things `list` stopped enumerating for them. */
	get: async (ctx: Ctx, projectId: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
		const rows = await enrichedProjects(ctx, access, [projectId]);
		const row = rows[0];
		if (!row) throw new Error(PROJECT_NOT_FOUND_MESSAGE);
		return row;
	},

	/** Throws unless the caller may log time to this project. */
	assertProjectMembership: async (ctx: Ctx, projectId: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanTrackOn(projectId);
	},

	listMembers: async (
		ctx: Ctx,
		projectId: string,
	): Promise<ProjectMemberRow[]> => {
		const access = await ctxAccess(ctx);
		// A plain Member sees nothing at project level, not even the team.
		access.assertCanViewProjectEntries(projectId);

		const [rows, logged] = await Promise.all([
			db
				.select({
					userId: projectMember.userId,
					name: shownName(ctx.organizationId),
					email: shownEmail(),
					role: projectMember.role,
					active: projectMember.active,
				})
				.from(projectMember)
				.innerJoin(user, eq(projectMember.userId, user.id))
				.where(
					and(
						eq(projectMember.organizationId, ctx.organizationId),
						eq(projectMember.projectId, projectId),
					),
				)
				.orderBy(shownName(ctx.organizationId)),
			// What each of them ever logged here — the Team page reads it beside
			// the role, so "who is this and do they still work here" is one look.
			db
				.select({
					userId: timeEntry.userId,
					seconds: SUM_SECONDS,
					last: sql<string | null>`max(${timeEntry.date})`,
				})
				.from(timeEntry)
				.where(
					and(
						eq(timeEntry.organizationId, ctx.organizationId),
						eq(timeEntry.projectId, projectId),
					),
				)
				.groupBy(timeEntry.userId),
		]);
		const byUser = new Map(logged.map((r) => [r.userId, r]));
		return rows.map((r) => ({
			...r,
			allTimeSeconds: Number(byUser.get(r.userId)?.seconds ?? 0),
			lastEntry: byUser.get(r.userId)?.last ?? null,
		}));
	},

	/** The five all-time numbers at the top of a project's page. Team Lead and
	 *  up, like everything else at project level. */
	overview: async (ctx: Ctx, projectId: string): Promise<ProjectOverview> => {
		const access = await ctxAccess(ctx);
		access.assertCanViewProjectEntries(projectId);
		await assertProjectInOrg(ctx, projectId);
		const { from, to } = await currentMonthKeysForOrg(ctx.organizationId);
		const onProject = and(
			eq(timeEntry.organizationId, ctx.organizationId),
			eq(timeEntry.projectId, projectId),
		);
		const [[all], [month]] = await Promise.all([
			db
				.select({
					seconds: SUM_SECONDS,
					entries: sql<string>`count(*)`,
					people: countDistinct(timeEntry.userId),
					first: sql<string | null>`min(${timeEntry.date})`,
					last: sql<string | null>`max(${timeEntry.date})`,
					overtime: sql<string>`coalesce(sum(case when ${timeEntry.overtime} then ${timeEntry.durationSeconds} else 0 end), 0)`,
				})
				.from(timeEntry)
				.where(onProject),
			db
				.select({
					seconds: SUM_SECONDS,
					people: countDistinct(timeEntry.userId),
				})
				.from(timeEntry)
				.where(
					and(onProject, gte(timeEntry.date, from), lte(timeEntry.date, to)),
				),
		]);
		return {
			allTimeSeconds: Number(all?.seconds ?? 0),
			entryCount: Number(all?.entries ?? 0),
			peopleCount: Number(all?.people ?? 0),
			firstEntry: all?.first ?? null,
			lastEntry: all?.last ?? null,
			overtimeSeconds: Number(all?.overtime ?? 0),
			monthSeconds: Number(month?.seconds ?? 0),
			monthPeople: Number(month?.people ?? 0),
		};
	},

	/** The active assignments of one person, for the Members page. Only the
	 *  projects whose roster the caller may manage are returned, which is the
	 *  gate `assignMember` and `removeMember` apply: an Admin sees all of them. */
	listForUser: async (ctx: Ctx, userId: string) => {
		const access = await ctxAccess(ctx);
		const rows = await db
			.select({
				projectId: project.id,
				projectName: project.name,
				clientName: client.name,
				status: project.status,
				role: projectMember.role,
			})
			.from(projectMember)
			.innerJoin(project, eq(projectMember.projectId, project.id))
			.innerJoin(client, eq(project.clientId, client.id))
			.where(
				and(
					eq(projectMember.organizationId, ctx.organizationId),
					eq(projectMember.userId, userId),
					eq(projectMember.active, true),
				),
			)
			.orderBy(asc(client.name), asc(project.name));
		return rows.filter((r) => access.canManageProjectMembers(r.projectId));
	},

	assignMember: async (ctx: Ctx, input: AssignProjectMemberInput) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProjectMembers(input.projectId);
		await assertProjectInOrg(ctx, input.projectId);
		// The capability check is about the PROJECT. Without this, any userId
		// made an assignment — and an assignment is one of the sources the close
		// sheet builds its rows from.
		await assertUserInOrg(ctx, input.userId);

		// The promise `listAssignable` makes, kept where it can be enforced: an
		// archived person keeps the assignments they had, and gets no new one or
		// re-activated old one. Only hiding them from the picker left the API,
		// the assistant and the MCP server free to staff a leaver.
		const archived = await db.query.memberProfile.findFirst({
			where: and(
				eq(memberProfile.organizationId, ctx.organizationId),
				eq(memberProfile.userId, input.userId),
				isNotNull(memberProfile.archivedAt),
			),
			columns: { id: true },
		});
		if (archived) {
			throw new Error("That person is archived. Restore them to assign them.");
		}

		// `canManageProjectMembers` only asks whether the caller may touch the
		// roster at all — Team Lead and up. Without this, a Team Lead (a rank
		// that passes that check) could hand out PM, including to themselves, or
		// re-rank an existing PM downward: one click on the new Team page. A
		// non-admin caller may neither assign a role above their own held rank
		// nor touch someone who already holds a role above it. Both ranks are
		// the ones the person HOLDS the project as: `team_lead` is PM rank for
		// somebody with a people list, but only on an active row — an inactive
		// row grants nothing.
		if (!access.isAdmin) {
			const [existing, targetLeadsPeople] = await Promise.all([
				db.query.projectMember.findFirst({
					where: and(
						eq(projectMember.organizationId, ctx.organizationId),
						eq(projectMember.projectId, input.projectId),
						eq(projectMember.userId, input.userId),
					),
					columns: { role: true, active: true },
				}),
				accessService.leadsPeople(ctx, input.userId),
			]);
			if (
				existing &&
				!access.canActOnProjectRole(
					input.projectId,
					existing.role,
					targetLeadsPeople && existing.active,
				)
			) {
				throw new AccessError("You cannot change this person's role");
			}
			if (
				!access.canActOnProjectRole(
					input.projectId,
					input.role,
					targetLeadsPeople,
				)
			) {
				throw new AccessError("You cannot assign that role");
			}
		}

		const before = await db.query.projectMember.findFirst({
			where: and(
				eq(projectMember.organizationId, ctx.organizationId),
				eq(projectMember.projectId, input.projectId),
				eq(projectMember.userId, input.userId),
			),
			columns: { role: true, active: true },
		});

		await db
			.insert(projectMember)
			.values({
				organizationId: ctx.organizationId,
				projectId: input.projectId,
				userId: input.userId,
				role: input.role,
				assignedByAdmin: access.isAdmin,
			})
			.onConflictDoUpdate({
				target: [projectMember.projectId, projectMember.userId],
				set: {
					role: input.role,
					active: true,
					// An Admin re-assign marks the row Admin-made. A non-admin keeps
					// the flag of a live row, but a revived inactive row loses it.
					assignedByAdmin: access.isAdmin
						? true
						: sql`${projectMember.assignedByAdmin} and ${projectMember.active}`,
					updatedAt: new Date(),
				},
				// A conflicting row is on this project, which is this org's, so
				// this never filters anything today. It keeps the write tenant-bound
				// on its own terms rather than by inference from the project.
				setWhere: eq(projectMember.organizationId, ctx.organizationId),
			});

		// The assignment may be the caller's own, which would leave the memoized
		// authorization picture describing the world before this write.
		invalidateCtxAccess(ctx);

		const [named] = await db
			.select({
				projectName: project.name,
				personName: shownName(ctx.organizationId),
			})
			.from(project)
			.innerJoin(user, eq(user.id, input.userId))
			.where(eq(project.id, input.projectId));
		await recordAudit(ctx, {
			kind: "project.member_assigned",
			target: {
				type: "project",
				id: input.projectId,
				label: named?.projectName ?? null,
			},
			subjectUserId: input.userId,
			changes:
				before?.active && before.role !== input.role
					? { role: { from: before.role, to: input.role } }
					: null,
			details: { role: input.role, person: named?.personName ?? null },
		});
	},

	/** Deactivates rather than deletes: the person stays on historical close
	 *  sheets (their hours were real) but the assignment grants nothing going
	 *  forward and they drop off future sheets. */
	removeMember: async (ctx: Ctx, input: RemoveProjectMemberInput) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProjectMembers(input.projectId);

		// Same ceiling as assignMember: a Team Lead may drop a plain Member but
		// not the PM (or another Team Lead who outranks their own assignment).
		if (!access.isAdmin) {
			const [existing, targetLeadsPeople] = await Promise.all([
				db.query.projectMember.findFirst({
					where: and(
						eq(projectMember.organizationId, ctx.organizationId),
						eq(projectMember.projectId, input.projectId),
						eq(projectMember.userId, input.userId),
					),
					columns: { role: true, active: true },
				}),
				accessService.leadsPeople(ctx, input.userId),
			]);
			if (
				existing &&
				!access.canActOnProjectRole(
					input.projectId,
					existing.role,
					targetLeadsPeople && existing.active,
				)
			) {
				throw new AccessError("You cannot remove this person");
			}
		}

		const [removed] = await db
			.update(projectMember)
			.set({ active: false, updatedAt: new Date() })
			.where(
				and(
					eq(projectMember.organizationId, ctx.organizationId),
					eq(projectMember.projectId, input.projectId),
					eq(projectMember.userId, input.userId),
				),
			)
			.returning({ role: projectMember.role });

		invalidateCtxAccess(ctx);

		if (removed) {
			const [named] = await db
				.select({
					projectName: project.name,
					personName: shownName(ctx.organizationId),
				})
				.from(project)
				.innerJoin(user, eq(user.id, input.userId))
				.where(eq(project.id, input.projectId));
			await recordAudit(ctx, {
				kind: "project.member_removed",
				target: {
					type: "project",
					id: input.projectId,
					label: named?.projectName ?? null,
				},
				subjectUserId: input.userId,
				details: { role: removed.role, person: named?.personName ?? null },
			});
		}
	},

	create: async (ctx: Ctx, input: CreateProjectInput) => {
		const access = await ctxAccess(ctx);
		access.assertCanCreateProjects();
		assertOwnUpload(ctx, input.icon);
		const preset = PROJECT_TYPE_PRESETS[input.type];
		// The shares set the hours of a budget for each person, by the month.
		const byPerson = input.budgetByPerson ?? preset.budgetByPerson;
		assertNoTypedHours(byPerson, input.budgetHours);
		const cadence = byPerson
			? "monthly"
			: (input.budgetCadence ?? preset.budgetCadence);
		// Only a total budget uses the delivery date.
		if (cadence === "total") {
			assertDeliveryAfterStart(input.startDate, input.deliveryDate);
		}

		const created = await db.transaction(async (tx) => {
			const ownedClient = await tx.query.client.findFirst({
				where: and(
					eq(client.id, input.clientId),
					eq(client.organizationId, ctx.organizationId),
				),
				columns: { id: true },
			});
			if (!ownedClient) throw new Error("Client not found");

			const [row] = await tx
				.insert(project)
				.values({
					organizationId: ctx.organizationId,
					name: input.name,
					clientId: input.clientId,
					code: input.code || null,
					type: input.type,
					icon: input.icon ?? null,
					budgetSeconds:
						input.budgetHours && !byPerson
							? Math.round(input.budgetHours * 3600)
							: null,
					// The type is only a preset for what the input omits.
					budgetCadence: cadence,
					budgetByPerson: byPerson,
					startDate: input.startDate ?? null,
					deliveryDate: input.deliveryDate ?? null,
					budgetAmount: input.budgetAmount ?? null,
					hourlyPrice: input.hourlyPrice ?? null,
				})
				.returning();
			if (!row) throw new Error("Failed to create project");

			// The creator becomes the project's PM (PRD §11.1). Without this a PM/TL
			// could create a project they immediately cannot close or staff.
			await tx.insert(projectMember).values({
				organizationId: ctx.organizationId,
				projectId: row.id,
				userId: ctx.userId,
				role: "pm",
				assignedByAdmin: access.isAdmin,
			});

			return row;
		});

		// The caller is now this project's PM, so re-resolve before returning —
		// otherwise the response would redact the money fields they just set.
		// The memoized picture predates the assignment above and would still say
		// "not a member", so it has to be dropped for the re-resolve to see it.
		invalidateCtxAccess(ctx);
		await emitEvent(ctx, "project.created", () =>
			projectWebhookPayload(ctx, created.id),
		);
		await recordAudit(ctx, {
			kind: "project.created",
			target: projectTarget(created),
			details: { type: created.type },
		});
		return projectsService.get(ctx, created.id);
	},

	update: async (ctx: Ctx, input: UpdateProjectInput) => {
		const access = await ctxAccess(ctx);
		// Editing budgets/prices is PM territory; TLs manage people, not config.
		access.assertCanManageProject(input.projectId);
		await assertProjectInOrg(ctx, input.projectId);
		assertOwnUpload(ctx, input.icon);

		// A patch: only the keys the caller sent are written, so a rename doesn't
		// have to carry the budget, the client and the task subset along with it
		// just to keep them. See updateProjectInput.
		const changes = await db.transaction(async (tx) => {
			const before = await tx.query.project.findFirst({
				where: and(
					eq(project.id, input.projectId),
					eq(project.organizationId, ctx.organizationId),
				),
			});
			if (input.clientId !== undefined) {
				const ownedClient = await tx.query.client.findFirst({
					where: and(
						eq(client.id, input.clientId),
						eq(client.organizationId, ctx.organizationId),
					),
					columns: { id: true },
				});
				if (!ownedClient) throw new Error("Client not found");
			}

			const patch: Partial<typeof project.$inferInsert> = {
				updatedAt: new Date(),
			};
			if (input.name !== undefined) patch.name = input.name;
			if (input.clientId !== undefined) patch.clientId = input.clientId;
			if (input.code !== undefined) patch.code = input.code || null;
			if (input.icon !== undefined) patch.icon = input.icon;
			if (input.openToOrg !== undefined) patch.openToOrg = input.openToOrg;
			// The hours budget, its cadence and the dates do not depend on the type.
			assertNoTypedHours(
				input.budgetByPerson ?? before?.budgetByPerson ?? false,
				input.budgetHours,
			);
			if (input.budgetHours !== undefined) {
				patch.budgetSeconds = input.budgetHours
					? Math.round(input.budgetHours * 3600)
					: null;
			}
			if (input.budgetCadence !== undefined) {
				patch.budgetCadence = input.budgetCadence;
			}
			if (input.budgetByPerson !== undefined) {
				patch.budgetByPerson = input.budgetByPerson;
			}
			// The shares set the hours of a budget for each person, by the month.
			if (input.budgetByPerson ?? before?.budgetByPerson) {
				patch.budgetCadence = "monthly";
				patch.budgetSeconds = null;
			}
			if (input.startDate !== undefined) patch.startDate = input.startDate;
			if (input.deliveryDate !== undefined) {
				patch.deliveryDate = input.deliveryDate;
			}
			// Only a total budget uses the delivery date.
			if ((patch.budgetCadence ?? before?.budgetCadence) === "total") {
				assertDeliveryAfterStart(
					patch.startDate === undefined ? before?.startDate : patch.startDate,
					patch.deliveryDate === undefined
						? before?.deliveryDate
						: patch.deliveryDate,
				);
			}
			// The type is only a preset, so changing it touches no other setting.
			if (input.type !== undefined) patch.type = input.type;
			if (input.budgetAmount !== undefined) {
				patch.budgetAmount = input.budgetAmount;
			}
			if (input.hourlyPrice !== undefined) {
				patch.hourlyPrice = input.hourlyPrice;
			}

			const [after] = await tx
				.update(project)
				.set(patch)
				// The organization again, not only the id: `assertProjectInOrg`
				// above is a separate statement, and the write is what must never
				// reach another tenant's row.
				.where(
					and(
						eq(project.id, input.projectId),
						eq(project.organizationId, ctx.organizationId),
					),
				)
				.returning();
			// A new budget or cadence starts the thresholds over.
			if (
				before &&
				after &&
				(before.budgetSeconds !== after.budgetSeconds ||
					before.budgetCadence !== after.budgetCadence)
			) {
				await resetBudgetAlerts(tx, input.projectId);
			}
			return {
				name: after?.name ?? before?.name ?? "",
				diff: diffFields(before, after, AUDITED_PROJECT_FIELDS),
			};
		});

		// Opening or closing the project changes what the caller may track on,
		// and the memoized picture was resolved before the write.
		if (input.openToOrg !== undefined) invalidateCtxAccess(ctx);
		if (changes.diff) {
			await recordAudit(ctx, {
				kind: "project.updated",
				target: projectTarget({ id: input.projectId, name: changes.name }),
				changes: changes.diff,
			});
		}
		await emitEvent(ctx, "project.updated", () =>
			projectWebhookPayload(ctx, input.projectId),
		);
		return projectsService.get(ctx, input.projectId);
	},

	/** Archive, never hard delete — agencies churn projects and history must
	 *  survive (close sheets and reports all read backwards). */
	archive: async (ctx: Ctx, projectId: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(projectId);
		await setProjectStatus(ctx, projectId, "archived");
	},

	unarchive: async (ctx: Ctx, projectId: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProject(projectId);
		await setProjectStatus(ctx, projectId, "active");
	},

	/** The tasks selectable on this project — its cherry-picked subset. */
	listTasks: async (ctx: Ctx, projectId: string) =>
		tasksService.listForProject(ctx, projectId),

	/** Assignable people: every active member of the org, for the team panel. Read
	 *  off `member` (not `projectMember`) so people with no assignment yet — the
	 *  ones you actually want to add — are in the list. Archived people are not:
	 *  they keep the assignments they already had, and can't be given new ones. */
	listAssignable: async (ctx: Ctx, projectId: string) => {
		const access = await ctxAccess(ctx);
		access.assertCanManageProjectMembers(projectId);
		const archived = await membersService.archivedUserIds(ctx);
		const rows = await db
			.select({
				userId: user.id,
				name: shownName(ctx.organizationId),
				email: shownEmail(),
			})
			.from(member)
			.innerJoin(user, eq(member.userId, user.id))
			.where(eq(member.organizationId, ctx.organizationId))
			.orderBy(asc(shownName(ctx.organizationId)));
		return rows.filter((r) => !archived.has(r.userId));
	},
};
