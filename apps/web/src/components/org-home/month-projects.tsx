import { formatReportHours } from "@farmer/core/lib/report-format";

import { projectColor, type ProjectGroup } from "#/lib/org-home.ts";

type MonthProject = {
	projectId: string;
	name: string;
	code: string | null;
	seconds: number;
};

/** The share of a project that the person did not track so far. */
export type MonthProjectGap = {
	projectId: string;
	name: string;
	code: string | null;
	sharePct: number | null;
	agreedSoFarSeconds: number;
	gapSeconds: number;
};

/** "Where November went": the person's month by project, a bar each. A project
 *  keeps the color it has in today's bar. A project with a share gap carries
 *  it under its bar, and shows even with no time this month. */
export function MonthProjects({
	monthName,
	projects,
	gaps,
	todayGroups,
}: {
	monthName: string;
	projects: readonly MonthProject[];
	gaps: readonly MonthProjectGap[];
	todayGroups: readonly ProjectGroup[];
}) {
	const gapOf = new Map(gaps.map((g) => [g.projectId, g]));
	const rows = [
		...projects,
		...gaps
			.filter((g) => !projects.some((p) => p.projectId === g.projectId))
			.map((g) => ({ ...g, seconds: 0 })),
	];
	const total = rows.reduce((sum, p) => sum + p.seconds, 0);
	const colorRank = new Map(todayGroups.map((g, i) => [g.projectId, i]));
	// A project not in today's bar takes the next free rank, never a rank in use.
	for (const p of rows) {
		if (!colorRank.has(p.projectId)) colorRank.set(p.projectId, colorRank.size);
	}
	return (
		<section>
			<div className="section-head">
				<h2 className="eyebrow">Where {monthName} went</h2>
				{rows.length > 0 && (
					<span className="text-sm text-muted-foreground">
						{rows.length} {rows.length === 1 ? "project" : "projects"}
					</span>
				)}
			</div>
			{rows.length === 0 ? (
				<p className="mt-3 text-sm text-muted-foreground">
					No project time this month yet.
				</p>
			) : (
				<ul className="mt-3 flex flex-col gap-3.5">
					{rows.map((p) => (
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
							<ShareGapCaption gap={gapOf.get(p.projectId)} />
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

/** "42,50 short of the 58,50 due before today · 50% share". Before today:
 *  the gap counts the working days that are over, not today. */
function ShareGapCaption({ gap }: { gap: MonthProjectGap | undefined }) {
	if (!gap) return null;
	return (
		<p className="mt-1.5 text-xs text-muted-foreground">
			<span className="font-medium text-bad">
				{formatReportHours(gap.gapSeconds)} short
			</span>{" "}
			of the {formatReportHours(gap.agreedSoFarSeconds)} due before today
			{gap.sharePct != null && ` · ${gap.sharePct}% share`}
		</p>
	);
}
