import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";

import { TEXT as BUDGET_TEXT } from "#/components/budget-meter.tsx";
import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { ActiveFill, useFillFrom } from "#/components/sidebar-fill.tsx";
import { SearchInput } from "#/components/ui/search-input.tsx";
import { type BudgetLike, budgetTone } from "#/lib/budget.ts";
import {
	groupProjects,
	PROJECT_TAB_TO,
	type ProjectRoute,
} from "#/lib/project-panel.ts";
import { cn } from "#/lib/utils.ts";
import { projectBudgetsQuery, projectsQuery } from "#/queries/projects.ts";

type Budget = BudgetLike;

/**
 * The projects panel's list: the projects the reader can see, under their
 * client, with the one on show marked. A row keeps the tab that is open, so
 * switching project on the Team page stays on Team.
 *
 * `route` is the last project route, kept by the caller while the panel closes,
 * so the list does not lose its mark halfway through the animation.
 */
export function ProjectsPanel({
	orgSlug,
	organizationName,
	route,
}: {
	orgSlug: string;
	organizationName: string;
	route: ProjectRoute;
}) {
	const [search, setSearch] = useState("");
	const { data: projects = [] } = useQuery(projectsQuery(orgSlug));
	const { data: budgetList } = useQuery(projectBudgetsQuery(orgSlug));
	const budgets = useMemo(
		() => new Map((budgetList ?? []).map((b) => [b.projectId, b])),
		[budgetList],
	);
	const groups = groupProjects(projects, search, organizationName);
	const fillFrom = useFillFrom(
		groups.flatMap((g) => g.rows.map((p) => p.id)),
		route.projectId,
	);

	return (
		<div className="flex flex-col pt-1">
			<SearchInput
				value={search}
				onValueChange={setSearch}
				placeholder="Search projects…"
			/>
			{groups.length === 0 && (
				<p className="px-2.5 pt-4 text-sm text-muted-foreground">
					{search.trim() === ""
						? "No active projects."
						: "Nothing matches your search."}
				</p>
			)}
			{groups.map((group) => (
				<div key={group.label} className="flex flex-col">
					<div className="eyebrow truncate px-2.5 pt-3 pb-1.5">
						{group.label}
					</div>
					<ul className="flex flex-col gap-px">
						{group.rows.map((project) => (
							<ProjectRow
								key={project.id}
								orgSlug={orgSlug}
								project={project}
								route={route}
								budget={budgets.get(project.id)}
								fillFrom={fillFrom}
							/>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}

function ProjectRow({
	orgSlug,
	project,
	route,
	budget,
	fillFrom,
}: {
	orgSlug: string;
	project: {
		id: string;
		name: string;
		code: string | null;
		icon: string | null;
	};
	route: ProjectRoute;
	budget: Budget | undefined;
	fillFrom: "top" | "bottom" | null;
}) {
	const isActive = project.id === route.projectId;
	return (
		<li>
			<Link
				to={PROJECT_TAB_TO[route.tab]}
				params={{ orgSlug, projectId: project.id }}
				aria-current={isActive ? "page" : undefined}
				className={cn(
					"relative flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-base ring-sidebar-ring outline-hidden transition-colors duration-(--dur-base) focus-visible:ring-2",
					isActive
						? "font-medium text-foreground"
						: "text-sidebar-foreground hover:text-foreground",
				)}
			>
				{isActive && <ActiveFill from={fillFrom} className="rounded-lg" />}
				<ProjectIcon
					icon={project.icon}
					name={project.name}
					size="sm"
					className="relative size-5 rounded-[5px] text-xs"
				/>
				<span className="relative min-w-0 flex-1 truncate">{project.name}</span>
				{project.code && (
					<span className="mono relative shrink-0 text-2xs text-faint">
						{project.code}
					</span>
				)}
				{budget && <BudgetPercent budget={budget} />}
			</Link>
		</li>
	);
}

/** The share of the hours budget used, in the colour of the budget meter. */
function BudgetPercent({ budget }: { budget: Budget }) {
	const percent = Math.round((budget.usedSeconds / budget.budgetSeconds) * 100);
	return (
		<span
			className={cn(
				"mono relative shrink-0 text-xs",
				BUDGET_TEXT[budgetTone(budget)],
			)}
		>
			{percent}%
		</span>
	);
}

/** The last project route, kept while the panel closes so the list is stable. */
export function useKeptRoute(route: ProjectRoute | null): ProjectRoute | null {
	const kept = useRef<ProjectRoute | null>(null);
	if (route) kept.current = route;
	return route ?? kept.current;
}
