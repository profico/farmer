import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { useToday } from "#/hooks/use-today.ts";
import { shareLine, shareWhen } from "#/lib/budget.ts";
import { projectShareLinesQuery } from "#/queries/projects.ts";

/**
 * The caller's own line under the project picker, for the month of the
 * entry's day (`day`, yyyy-MM-dd). Empty without a share.
 */
export function ShareLine({
	projectId,
	day,
	timezone,
}: {
	projectId: string | null;
	day: string | undefined;
	timezone: string;
}) {
	const orgSlug = useOrgSlug();
	const userId = useRouteContext({
		from: "/$orgSlug",
		select: (context) => context.session.user.id,
	});
	const today = useToday(timezone);
	const when = day ? shareWhen(day, today) : "this month";
	// The current month stays the server's default, which the other screens share.
	const month =
		when === "this month" || !day ? undefined : `${day.slice(0, 7)}-01`;
	const { data } = useQuery({
		...projectShareLinesQuery(orgSlug, projectId ?? "", month),
		enabled: projectId != null && projectId !== "",
	});
	const own = data?.lines.find((line) => line.userId === userId);
	const text = shareLine(own, when);
	if (!text) return null;
	return <p className="text-xs text-muted-foreground">{text}</p>;
}
