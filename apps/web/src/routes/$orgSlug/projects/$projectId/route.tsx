import { createFileRoute, Outlet, useLocation } from "@tanstack/react-router";

import { ProjectHub } from "#/components/projects/project-hub.tsx";
import { Page } from "#/components/ui/page-header.tsx";
import { projectRouteOf } from "#/lib/project-panel.ts";
import { projectQuery } from "#/queries/projects.ts";

// The head stays on screen while a tab loads: only the tab's own body
// suspends.
export const Route = createFileRoute("/$orgSlug/projects/$projectId")({
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData(
			projectQuery(params.orgSlug, params.projectId),
		),
	// A form or a sort order must not carry over to a different project.
	remountDeps: ({ params }) => params.projectId,
	component: ProjectLayout,
});

function ProjectLayout() {
	const { organization } = Route.useRouteContext();
	const { projectId } = Route.useParams();
	const { pathname } = useLocation();
	const tab = projectRouteOf(pathname, organization.slug)?.tab ?? "overview";

	return (
		<Page>
			<ProjectHub
				orgSlug={organization.slug}
				projectId={projectId}
				current={tab}
			/>
			<Outlet />
		</Page>
	);
}
