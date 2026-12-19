import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { shareLine } from "#/lib/budget.ts";
import { projectShareLinesQuery } from "#/queries/projects.ts";

/** The caller's own line under the project picker: "61 of 84 h this month".
 *  It reads one cached query and shows nothing without a share. */
export function ShareLine({ projectId }: { projectId: string | null }) {
	const orgSlug = useOrgSlug();
	const userId = useRouteContext({
		from: "/$orgSlug",
		select: (context) => context.session.user.id,
	});
	const { data } = useQuery({
		...projectShareLinesQuery(orgSlug, projectId ?? ""),
		enabled: projectId != null && projectId !== "",
	});
	const own = data?.lines.find((line) => line.userId === userId);
	const text = shareLine(own);
	if (!text) return null;
	return <p className="text-xs text-muted-foreground">{text}</p>;
}
