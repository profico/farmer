import { formatReportHours } from "@farmer/core/lib/report-format";

import { projectColor, type ProjectGroup } from "#/lib/org-home.ts";

type MonthProject = {
	projectId: string;
	name: string;
	code: string | null;
	seconds: number;
};

/** "Where November went": the person's month by project, a bar each. A project
 *  keeps the color it has in today's bar. */
export function MonthProjects({
	monthName,
	projects,
	todayGroups,
}: {
	monthName: string;
	projects: readonly MonthProject[];
	todayGroups: readonly ProjectGroup[];
}) {
	const total = projects.reduce((sum, p) => sum + p.seconds, 0);
	const colorRank = new Map(todayGroups.map((g, i) => [g.projectId, i]));
	// A project not in today's bar takes the next free rank, never a rank in use.
	for (const p of projects) {
		if (!colorRank.has(p.projectId)) colorRank.set(p.projectId, colorRank.size);
	}
	return (
		<section>
			<div className="section-head">
				<h2 className="eyebrow">Where {monthName} went</h2>
				{projects.length > 0 && (
					<span className="text-sm text-muted-foreground">
						{projects.length} {projects.length === 1 ? "project" : "projects"}
					</span>
				)}
			</div>
			{projects.length === 0 ? (
				<p className="mt-3 text-sm text-muted-foreground">
					No project time this month yet.
				</p>
			) : (
				<ul className="mt-3 flex flex-col gap-3.5">
					{projects.map((p) => (
						<li key={p.projectId} className="min-w-0">
							<div className="flex items-baseline justify-between gap-3 text-sm">
								<span className="min-w-0 truncate">
									{p.code && (
										<span className="mr-1.5 text-muted-foreground">
											{p.code}
										</span>
									)}
									{p.name}
								</span>
								<span className="mono shrink-0">
									{formatReportHours(p.seconds)}
								</span>
							</div>
							<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line2">
								<span
									className="block h-full rounded-full"
									style={{
										width: `${total > 0 ? (p.seconds / total) * 100 : 0}%`,
										background: projectColor(colorRank.get(p.projectId) ?? 0),
									}}
								/>
							</div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
