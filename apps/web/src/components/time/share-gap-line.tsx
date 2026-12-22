import { formatReportHours } from "@farmer/core/lib/report-format";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { myShareGapsQuery } from "#/queries/projects.ts";

/** The projects where the person tracked less than their share this month, on
 *  every view of the timesheet. Never holds the page back. */
export function ShareGapLine({
	orgSlug,
	today,
}: {
	orgSlug: string;
	today: string;
}) {
	const { data: gaps } = useQuery({
		...myShareGapsQuery(orgSlug, today),
		placeholderData: keepPreviousData,
	});
	if (!gaps?.length) return null;
	return (
		<ul
			aria-label="Under your share this month"
			className="mt-4 flex shrink-0 flex-wrap gap-x-5 gap-y-2 text-sm"
		>
			{gaps.map((gap) => (
				<li key={gap.projectId} className="flex min-w-0 items-center gap-2">
					<ProjectIcon icon={gap.icon} name={gap.name} size="xs" />
					<span className="min-w-0 truncate">{gap.name}</span>
					<span className="shrink-0 text-bad">
						{formatReportHours(gap.gapSeconds)} short of your share
					</span>
				</li>
			))}
		</ul>
	);
}
