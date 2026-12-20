import { useQuery } from "@tanstack/react-query";

import { budgetHours } from "#/lib/budget.ts";
import { myShareGapsQuery } from "#/queries/projects.ts";

/** The projects where the person tracked less than their share so far. Nothing when there is none. */
export function ShareGaps({
	orgSlug,
	today,
}: {
	orgSlug: string;
	today: string;
}) {
	const { data: gaps } = useQuery(myShareGapsQuery(orgSlug, today));
	if (!gaps || gaps.length === 0) return null;
	return (
		<section className="mb-7">
			<div className="section-head">
				<h2 className="eyebrow">Not tracked so far</h2>
			</div>
			<ul className="mt-3 flex flex-col gap-2">
				{gaps.map((g) => (
					<li
						key={g.projectId}
						className="flex items-baseline justify-between gap-3 text-sm"
					>
						<span className="min-w-0 truncate">
							{g.code && (
								<span className="mr-1.5 text-muted-foreground">{g.code}</span>
							)}
							{g.name}
						</span>
						<span className="mono shrink-0 text-bad">
							{budgetHours(g.gapSeconds)} h
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}
