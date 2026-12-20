import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { budgetHours } from "#/lib/budget.ts";
import { myShareGapsQuery } from "#/queries/projects.ts";

/** The projects where the person tracked less than their share so far.
 *  Nothing when there is none. Suspends: Home wraps it in a Suspense with no
 *  fallback, so the server and the client render the same list. */
export function ShareGaps({
	orgSlug,
	today,
}: {
	orgSlug: string;
	today: string;
}) {
	const { data: gaps } = useSuspenseQuery(myShareGapsQuery(orgSlug, today));
	if (gaps.length === 0) return null;
	return (
		<section className="mb-7">
			<div className="section-head">
				<h2 className="eyebrow">Not tracked so far</h2>
			</div>
			<ul className="mt-3 flex flex-col gap-2">
				{gaps.map((g) => (
					<li
						key={g.projectId}
						className="flex items-center justify-between gap-3 text-sm"
					>
						<Link
							to="/$orgSlug/projects/$projectId"
							params={{ orgSlug, projectId: g.projectId }}
							className="flex min-w-0 items-center gap-2 hover:text-primary"
						>
							<ProjectIcon icon={g.icon} name={g.name} size="sm" />
							<span className="min-w-0 truncate">
								{g.code && (
									<span className="mr-1.5 text-muted-foreground">{g.code}</span>
								)}
								{g.name}
							</span>
						</Link>
						<span className="mono shrink-0 text-bad">
							{budgetHours(g.gapSeconds)} h
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}
