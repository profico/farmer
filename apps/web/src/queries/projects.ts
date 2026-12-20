import { type QueryClient, queryOptions } from "@tanstack/react-query";

import {
	getProject,
	getProjectBudget,
	getProjectBudgetSeries,
	getProjectCard,
	getProjectOverview,
	getMyShareGaps,
	listProjectGaps,
	getProjectShareLines,
	listProjectShareRows,
	listAssignableMembers,
	listProjectBudgets,
	listMyProjects,
	listProjectMembers,
	listProjects,
	listUserProjects,
	listProjectTasks,
} from "#/server/projects.ts";

import { queryKeys } from "./keys.ts";

export const projectsQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects],
		queryFn: () => listProjects(),
	});

export const myProjectsQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects, "mine"],
		queryFn: () => listMyProjects(),
	});

export const projectQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects, "detail", projectId],
		queryFn: () => getProject({ data: projectId }),
	});

// Under the time-entries root, not the projects one: both are numbers rolled
// up from time entries (the all-time strip, and each row's logged hours), so
// a write from Log time or Book time off already moves them, without the
// dialogs needing to know a project page happens to be open. Keyed under
// "projects" they sat outside every invalidation a time-entry write does —
// `AddBlockDialog` only ever stales the time-entries family — so the strip and
// the roster's hours read stale until something else (a navigation, a project
// list refetch) happened to refresh them.
export const projectOverviewQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "project-overview", projectId],
		queryFn: () => getProjectOverview({ data: projectId }),
	});

export const projectMembersQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "project-members", projectId],
		queryFn: () => listProjectMembers({ data: projectId }),
	});

export const userProjectsQuery = (org: string, userId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects, "by-user", userId],
		queryFn: () => listUserProjects({ data: userId }),
		// The Add button trusts this list, so never serve it from the cache.
		staleTime: 0,
	});

export const assignableMembersQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects, "assignable", projectId],
		queryFn: () => listAssignableMembers({ data: projectId }),
	});

export const projectTasksQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).projects, "tasks", projectId],
		queryFn: () => listProjectTasks({ data: projectId }),
	});

// Under the time-entries root, like the budget, so a new entry refreshes it.
export const projectCardQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "project-card", projectId],
		queryFn: () => getProjectCard({ data: projectId }),
		staleTime: 60_000,
	});

// Under the time-entries root, so every time-entry write refreshes the meters.
export const projectBudgetQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budget", projectId],
		queryFn: () => getProjectBudget({ data: projectId }),
	});

// Under the "budget" key, so the same writes refresh the graph.
export const projectBudgetSeriesQuery = (org: string, projectId: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budget", "series", projectId],
		queryFn: () => getProjectBudgetSeries({ data: projectId }),
	});

// Under the "budget" key too: a time entry moves the tracked hours of a line.
export const projectShareLinesQuery = (
	org: string,
	projectId: string,
	month?: string,
) =>
	queryOptions({
		queryKey: [
			...queryKeys(org).timeEntries,
			"budget",
			"people",
			projectId,
			month ?? "now",
		],
		queryFn: () => getProjectShareLines({ data: { projectId, month } }),
	});

// `today` in the key: a tab left open past midnight reads the new day.
export const myShareGapsQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budget", "my-gaps", today],
		queryFn: () => getMyShareGaps(),
	});

export const projectGapsQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budget", "project-gaps", today],
		queryFn: () => listProjectGaps(),
		// A round of queries for each project with shares: not on each focus.
		staleTime: 5 * 60_000,
	});

export const projectShareRowsQuery = (
	org: string,
	projectId: string,
	month: string,
) =>
	queryOptions({
		queryKey: [
			...queryKeys(org).timeEntries,
			"budget",
			"share-rows",
			projectId,
			month,
		],
		queryFn: () => listProjectShareRows({ data: { projectId, month } }),
	});

export const projectBudgetsQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budgets"],
		queryFn: () => listProjectBudgets(),
	});

// A project edit changes the budget and its window, not only the hours.
export const invalidateBudgets = (queryClient: QueryClient, org: string) =>
	Promise.all([
		queryClient.invalidateQueries({
			queryKey: [...queryKeys(org).timeEntries, "budget"],
		}),
		queryClient.invalidateQueries({
			queryKey: projectBudgetsQuery(org).queryKey,
		}),
	]);
