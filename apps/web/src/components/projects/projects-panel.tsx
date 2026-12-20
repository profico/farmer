import { ListBulletsIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useMemo, useState } from "react";

import { TEXT as BUDGET_TEXT } from "#/components/budget-meter.tsx";
import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { ActiveFill, useFillFrom } from "#/components/sidebar-fill.tsx";
import { SearchInput } from "#/components/ui/search-input.tsx";
import { type BudgetLike, budgetTone } from "#/lib/budget.ts";
import { type ProjectRole, projectPageAccess } from "#/lib/project-access.ts";
import {
	groupProjects,
	PROJECT_TAB_TO,
	type ProjectRoute,
	type ProjectTab,
	tabFor,
} from "#/lib/project-panel.ts";
import { cn } from "#/lib/utils.ts";
import { projectBudgetsQuery, projectsQuery } from "#/queries/projects.ts";

const ROW_CLASS =
	"relative flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-base ring-sidebar-ring outline-hidden transition-colors duration-(--dur-base) focus-visible:ring-2";

/** The fill's key for the Overview row; no project id looks like it. */
const OVERVIEW_ID = "overview";

/**
 * The projects panel's list: the projects the reader may open, under their
 * client, with the one on show marked. A row keeps the tab that is open where
 * the target allows it, so switching project on the Team page stays on Team.
 *
 * `route` is the last project route, kept by the caller while the panel closes,
 * so the list does not lose its mark halfway through the animation. `open`
 * stops the queries from running while another section is on show.
 */
export function ProjectsPanel({
	orgSlug,
	organizationName,
	isAdmin,
	route,
	open,
}: {
	orgSlug: string;
	organizationName: string;
	isAdmin: boolean;
	/** Null on the Projects list: the Overview row is the one on show. */
	route: ProjectRoute | null;
	open: boolean;
}) {
	const [search, setSearch] = useState("");
	const titleId = useId();
	const { data: projects = [] } = useQuery({
		...projectsQuery(orgSlug),
		enabled: open,
	});
	const { data: budgetList } = useQuery({
		...projectBudgetsQuery(orgSlug),
		enabled: open,
	});
	const budgets = useMemo(
		() => new Map((budgetList ?? []).map((b) => [b.projectId, b])),
		[budgetList],
	);
	// A row that cannot open does not belong here, except the one on show.
	const groups = groupProjects(
		projects,
		search,
		organizationName,
		(p) =>
			p.id === route?.projectId ||
			(p.status === "active" && projectPageAccess(isAdmin, p.myRole).canView),
	);
	const fillFrom = useFillFrom(
		[OVERVIEW_ID, ...groups.flatMap((g) => g.rows.map((p) => p.id))],
		route?.projectId ?? OVERVIEW_ID,
	);

	return (
		<nav aria-label="Projects" className="flex flex-col">
			{/* `-mx-2.5 px-2.5` spans the scroller's padding, so rows do not show at the sides. */}
			<div className="sticky-head -mx-2.5 flex flex-col gap-2 px-2.5 pt-1 pb-1">
				<Link
					to="/$orgSlug/projects"
					params={{ orgSlug }}
					aria-current={route ? undefined : "page"}
					className={cn(
						ROW_CLASS,
						route
							? "text-sidebar-foreground hover:text-foreground"
							: "font-medium text-foreground",
					)}
				>
					{!route && <ActiveFill from={fillFrom} className="rounded-lg" />}
					<ListBulletsIcon aria-hidden className="relative size-5 p-0.5" />
					<span className="relative">Overview</span>
				</Link>
				<SearchInput
					value={search}
					onValueChange={setSearch}
					placeholder="Search projects…"
				/>
			</div>
			{groups.length === 0 && (
				<p className="px-2.5 pt-4 text-sm text-muted-foreground">
					{search.trim() === ""
						? "No active projects."
						: "Nothing matches your search."}
				</p>
			)}
			{groups.map((group, index) => (
				<div key={group.label} className="flex flex-col">
					<h3
						id={`${titleId}-${index}`}
						className="eyebrow truncate px-2.5 pt-3 pb-1.5"
					>
						{group.label}
					</h3>
					<ul
						aria-labelledby={`${titleId}-${index}`}
						className="flex flex-col gap-px"
					>
						{group.rows.map((project) => (
							<ProjectRow
								key={project.id}
								orgSlug={orgSlug}
								project={project}
								isAdmin={isAdmin}
								isActive={project.id === route?.projectId}
								openTab={route?.tab ?? "overview"}
								budget={budgets.get(project.id)}
								fillFrom={fillFrom}
							/>
						))}
					</ul>
				</div>
			))}
		</nav>
	);
}

function ProjectRow({
	orgSlug,
	project,
	isAdmin,
	isActive,
	openTab,
	budget,
	fillFrom,
}: {
	orgSlug: string;
	project: {
		id: string;
		name: string;
		code: string | null;
		icon: string | null;
		status: string;
		myRole: ProjectRole | null;
		openToOrg: boolean;
	};
	isAdmin: boolean;
	isActive: boolean;
	/** The tab on show, kept when the target allows it. */
	openTab: ProjectTab;
	budget: BudgetLike | undefined;
	fillFrom: "top" | "bottom" | null;
}) {
	const archived = project.status === "archived";
	const tab = tabFor(
		openTab,
		projectPageAccess(isAdmin, project.myRole, project.openToOrg),
	);
	return (
		<li>
			<Link
				to={PROJECT_TAB_TO[tab]}
				params={{ orgSlug, projectId: project.id }}
				aria-current={isActive ? "page" : undefined}
				className={cn(
					ROW_CLASS,
					isActive
						? "font-medium text-foreground"
						: "text-sidebar-foreground hover:text-foreground",
					archived && "opacity-60",
				)}
			>
				{isActive && <ActiveFill from={fillFrom} className="rounded-lg" />}
				<ProjectIcon
					icon={project.icon}
					name={project.name}
					size="sm"
					className="relative size-5 rounded-[5px] text-xs"
				/>
				<span className="relative flex min-w-0 flex-1 items-baseline gap-1.5">
					<span className="truncate">{project.name}</span>
					{budget && <BudgetPercent budget={budget} />}
				</span>
				{archived && (
					<span className="relative shrink-0 text-2xs text-muted-foreground">
						archived
					</span>
				)}
				{project.code && (
					<span className="mono relative shrink-0 text-2xs text-faint">
						{project.code}
					</span>
				)}
			</Link>
		</li>
	);
}

/** The share of the hours budget used, in the colour of the budget meter. */
function BudgetPercent({ budget }: { budget: BudgetLike }) {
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

/** The last project route, kept while the panel closes so the list is stable.
 *  State, set during render, rather than a ref that render would read. */
export function useKeptRoute(route: ProjectRoute | null): ProjectRoute | null {
	const [kept, setKept] = useState(route);
	if (
		route &&
		(route.projectId !== kept?.projectId || route.tab !== kept.tab)
	) {
		setKept(route);
	}
	return route ?? kept;
}
