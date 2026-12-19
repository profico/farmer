import { ArrowLeftIcon } from "@phosphor-icons/react";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";

import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { StatusPill } from "#/components/status-pill.tsx";
import { AddBlockDialog } from "#/components/time/add-block-dialog.tsx";
import { returnLinkClass } from "#/components/time/time-toolbar.tsx";
import { Button } from "#/components/ui/button.tsx";
import { useToday } from "#/hooks/use-today.ts";
import { projectPageAccess } from "#/lib/project-access.ts";
import { PROJECT_TAB_TO, type ProjectTab } from "#/lib/project-panel.ts";
import { cn } from "#/lib/utils.ts";
import { projectQuery } from "#/queries/projects.ts";

const TYPE_LABEL = {
	product_team: "Product team",
	fixed_scope: "Fixed scope",
	hourly: "Hourly",
	maintenance: "Maintenance",
	internal: "Internal",
} as const;

const TAB_LABEL = {
	overview: "Overview",
	team: "Team",
	settings: "Settings",
} as const satisfies Record<ProjectTab, string>;

/**
 * The head of a project's three pages: its mark, name and facts, "Log time" on
 * the title row, and the tabs under it. The projects panel is the way back to
 * the list, so there is no back link.
 *
 * The tab row draws the line under the head. A stat band that follows it
 * draws no top line of its own (`hub-tabs` in styles.css).
 */
export function ProjectHub({
	orgSlug,
	projectId,
	current,
}: {
	orgSlug: string;
	projectId: string;
	current: ProjectTab;
}) {
	const { data: project } = useSuspenseQuery(projectQuery(orgSlug, projectId));
	const { organization, role } = useRouteContext({ from: "/$orgSlug" });
	const today = useToday(organization.timezone);
	const isAdmin = role === "owner" || role === "admin";
	const access = projectPageAccess(isAdmin, project.myRole, project.openToOrg);
	const archived = project.status === "archived";
	const tabs: ProjectTab[] = [
		"overview",
		...(access.canManageTeam ? (["team"] as const) : []),
		...(access.canManageSettings ? (["settings"] as const) : []),
	];

	return (
		<>
			{/* No sidebar below md, so the panel is not there to go back with. */}
			<Link
				to="/$orgSlug/projects"
				params={{ orgSlug }}
				className={`${returnLinkClass} mb-4 inline-flex items-center gap-1 md:hidden`}
			>
				<ArrowLeftIcon weight="regular" className="size-3.5" />
				Projects
			</Link>
			<header className="mb-6 flex items-start justify-between gap-4">
				<div className="min-w-0">
					<h1 className="h1">
						<span className="flex items-center gap-3">
							<ProjectIcon icon={project.icon} name={project.name} />
							<span className="min-w-0">
								{project.code && (
									<span className="mono mr-2 text-xl text-muted-foreground">
										[{project.code}]
									</span>
								)}
								{project.name}
							</span>
						</span>
					</h1>
					<p className="lede mt-2 max-w-[62ch]">
						<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<span>{project.client?.name ?? "—"}</span>
							<span aria-hidden>·</span>
							<span>{TYPE_LABEL[project.type]}</span>
							<span aria-hidden>·</span>
							<StatusPill tone={archived ? "neutral" : "positive"}>
								{archived ? "Archived" : "Active"}
							</StatusPill>
							{access.canView && (
								<>
									<span aria-hidden>·</span>
									<span>
										{project.contributorCount}{" "}
										{project.contributorCount === 1 ? "person" : "people"}
									</span>
								</>
							)}
						</span>
					</p>
				</div>
				{access.canLogTime && !archived && (
					<AddBlockDialog
						timezone={organization.timezone}
						defaultDate={today}
						defaultProjectId={projectId}
						trigger={<Button className="shrink-0">Log time</Button>}
					/>
				)}
			</header>
			{/* One tab is no choice, so the row is left out. */}
			{tabs.length > 1 && (
				<nav
					aria-label="Project"
					data-slot="hub-tabs"
					className="-mx-(--island-px) mb-6 flex gap-6 overflow-x-auto overscroll-x-contain border-b border-line px-(--island-px) [scrollbar-width:none] has-[+[data-slot=stat-tiles]]:mb-0"
				>
					{tabs.map((tab) => (
						<Link
							key={tab}
							to={PROJECT_TAB_TO[tab]}
							params={{ orgSlug, projectId }}
							aria-current={tab === current ? "page" : undefined}
							className={cn(
								"inline-flex shrink-0 rounded-sm border-b-2 py-2.5 text-sm ring-ring outline-hidden transition-colors duration-(--dur-base) focus-visible:ring-2",
								tab === current
									? "border-primary text-foreground"
									: "border-transparent text-muted-foreground hover:text-foreground",
							)}
						>
							{TAB_LABEL[tab]}
						</Link>
					))}
				</nav>
			)}
		</>
	);
}
