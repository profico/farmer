import {
	assignProjectMemberInput,
	clearProjectShareInput,
	createProjectInput,
	listProjectMembersInput,
	memberUserIdInput,
	projectIdInput,
	projectSharesMonthInput,
	removeProjectMemberInput,
	setProjectShareInput,
	updateProjectInput,
} from "@farmer/core/schema";
import { createServerFn } from "@tanstack/react-start";

import { orgMiddleware } from "./auth";

// None of these are admin-gated at the middleware any more. Project management
// is a per-project role (Team Lead adds people, PM sees money, both can exist
// without org admin), so authorization is resolved inside projectsService
// against the caller's assignment — an org-wide admin check here would lock out
// exactly the people the §4 matrix is meant to empower.

export const listProjects = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.list(context.ctx);
	});

// Projects the caller may log time against (feeds the time-entry picker).
export const listMyProjects = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.listMine(context.ctx);
	});

export const getProject = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.get(context.ctx, projectId);
	});

// The hover card. Each part checks its own access in the service.
export const getProjectCard = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectCardService } = await import("@farmer/core/services");
		return projectCardService.get(context.ctx, projectId);
	});

// The strip at the top of a project's page. Team Lead and up, in the service.
export const getProjectOverview = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.overview(context.ctx, projectId);
	});

export const listProjectMembers = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(listProjectMembersInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.listMembers(context.ctx, projectId);
	});

// Org members not yet on the project — the "add someone" picker.
export const listAssignableMembers = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.listAssignable(context.ctx, projectId);
	});

// One person's assignments, for the Members page.
export const listUserProjects = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(memberUserIdInput)
	.handler(async ({ data: userId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.listForUser(context.ctx, userId);
	});

export const assignProjectMember = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(assignProjectMemberInput)
	.handler(async ({ data, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.assignMember(context.ctx, data);
	});

export const removeProjectMember = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(removeProjectMemberInput)
	.handler(async ({ data, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.removeMember(context.ctx, data);
	});

export const createProject = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(createProjectInput)
	.handler(async ({ data, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		const project = await projectsService.create(context.ctx, data);
		const { getPostHogClient } = await import("../lib/posthog-server");
		const posthog = getPostHogClient();
		if (posthog) {
			posthog.capture({
				distinctId: context.ctx.userId,
				event: "project_created",
				properties: {
					organization_id: context.ctx.organizationId,
					project_id: project.id,
					project_type: data.type,
					has_budget: Boolean(data.budgetHours || data.budgetAmount),
				},
			});
			await posthog.flush();
		}
		return project;
	});

export const updateProject = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(updateProjectInput)
	.handler(async ({ data, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.update(context.ctx, data);
	});

export const archiveProject = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.archive(context.ctx, projectId);
	});

export const unarchiveProject = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.unarchive(context.ctx, projectId);
	});

export const listProjectTasks = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectsService } = await import("@farmer/core/services");
		return projectsService.listTasks(context.ctx, projectId);
	});

// The hours-budget meter of one project. Null when it has no hours budget.
export const getProjectBudget = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectBudgetsService } = await import("@farmer/core/services");
		return projectBudgetsService.usage(context.ctx, projectId);
	});

// The hours of one project for each period of its budget window.
export const getProjectBudgetSeries = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectIdInput)
	.handler(async ({ data: projectId, context }) => {
		const { projectBudgetsService } = await import("@farmer/core/services");
		return projectBudgetsService.series(context.ctx, projectId);
	});

// The meters of every budgeted project the caller may log time on.
export const listProjectBudgets = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { projectBudgetsService } = await import("@farmer/core/services");
		return projectBudgetsService.usageMany(context.ctx);
	});

// The lines for each person of one project. Null when it has none.
export const getProjectShareLines = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectSharesMonthInput)
	.handler(async ({ data, context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		return projectSharesService.lines(context.ctx, data.projectId, {
			month: data.month,
		});
	});

export const getMyShareGaps = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		return projectSharesService.myGaps(context.ctx);
	});

export const listProjectGaps = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		return projectSharesService.gapsByProject(context.ctx);
	});

// The share that applies to each person in a month, for the share control.
export const listProjectShareRows = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(projectSharesMonthInput.required({ month: true }))
	.handler(async ({ data, context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		return projectSharesService.rows(context.ctx, data.projectId, data.month);
	});

export const setProjectShare = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(setProjectShareInput)
	.handler(async ({ data, context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		await projectSharesService.set(context.ctx, data);
	});

export const clearProjectShare = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(clearProjectShareInput)
	.handler(async ({ data, context }) => {
		const { projectSharesService } = await import("@farmer/core/services");
		await projectSharesService.clear(context.ctx, data);
	});
