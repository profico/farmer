import { matchesSearch } from "@farmer/core/lib/search";

export type ProjectTab = "overview" | "team" | "settings";

export type ProjectRoute = { projectId: string; tab: ProjectTab };

/** The route of each tab, so the panel and the tab row name them once. */
export const PROJECT_TAB_TO = {
	overview: "/$orgSlug/projects/$projectId",
	team: "/$orgSlug/projects/$projectId/team",
	settings: "/$orgSlug/projects/$projectId/settings",
} as const satisfies Record<ProjectTab, string>;

/** The project and the tab that a path shows, or null outside a project. */
export function projectRouteOf(
	pathname: string,
	orgSlug: string,
): ProjectRoute | null {
	const [org, section, projectId, tab, ...rest] = pathname
		.split("/")
		.filter(Boolean);
	if (org !== orgSlug || section !== "projects" || !projectId) return null;
	if (rest.length > 0) return null;
	if (tab === undefined) return { projectId, tab: "overview" };
	if (tab === "team" || tab === "settings") return { projectId, tab };
	return null;
}

type PanelProject = {
	id: string;
	name: string;
	code: string | null;
	status: string;
	client: { name: string; isInternal: boolean } | null;
};

export type ProjectGroup<P extends PanelProject> = {
	label: string;
	rows: P[];
};

/** Active projects that match the search, under their client. The internal
 *  client goes last, under the workspace name. */
export function groupProjects<P extends PanelProject>(
	projects: P[],
	query: string,
	workspaceName: string,
): ProjectGroup<P>[] {
	const groups = new Map<
		string,
		{ label: string; internal: boolean; rows: P[] }
	>();
	const shown = projects.filter(
		(p) =>
			p.status === "active" &&
			matchesSearch(query, [p.name, p.code, p.client?.name]),
	);
	for (const p of shown) {
		const internal = p.client?.isInternal ?? false;
		const label = internal ? workspaceName : (p.client?.name ?? "—");
		const key = `${internal}:${label}`;
		const group = groups.get(key) ?? { label, internal, rows: [] };
		group.rows.push(p);
		groups.set(key, group);
	}
	return [...groups.values()]
		.sort(
			(a, b) =>
				Number(a.internal) - Number(b.internal) ||
				a.label.localeCompare(b.label),
		)
		.map((g) => ({
			label: g.label,
			rows: g.rows.sort((a, b) => a.name.localeCompare(b.name)),
		}));
}
