import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";

import { PersonAvatar } from "#/components/person-avatar.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { budgetHours, shareLeftSeconds, shareLine } from "#/lib/budget.ts";
import { formatMonthKey } from "#/lib/format-date.ts";
import { cn } from "#/lib/utils.ts";
import { projectShareLinesQuery } from "#/queries/projects.ts";

/** "People this month": one row for each person with a share. A PM and an
 *  admin get every row, any other person gets their own. Nothing is drawn for
 *  a project without lines for each person. */
export function PeopleThisMonth({
	orgSlug,
	projectId,
	canSetShares,
}: {
	orgSlug: string;
	projectId: string;
	/** A PM or an admin: a flexible person with no share sees the reason. */
	canSetShares: boolean;
}) {
	const { data } = useQuery(projectShareLinesQuery(orgSlug, projectId));
	if (!data) return null;
	return (
		<section aria-labelledby="people-this-month" className="mb-6 max-w-3xl">
			<h2 id="people-this-month" className="mb-2 text-sm font-medium">
				People this month
				<span className="ml-2 font-normal text-muted-foreground">
					{formatMonthKey(data.month.slice(0, 7))}
				</span>
			</h2>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Person</TableHead>
						<TableHead className="text-right">Share</TableHead>
						<TableHead className="text-right">Agreed h</TableHead>
						<TableHead className="text-right">Tracked h</TableHead>
						<TableHead className="text-right">Left h</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{data.lines.length === 0 ? (
						<TableRow>
							<TableCell colSpan={5} className="py-6 text-muted-foreground">
								{canSetShares
									? "Nobody has a share yet. Set shares on the Team page."
									: "You have no share on this project this month."}
							</TableCell>
						</TableRow>
					) : (
						data.lines.map((line) => {
							const left = shareLeftSeconds(line);
							return (
								<TableRow key={line.userId}>
									<TableCell>
										<span className="flex items-center gap-3">
											<PersonAvatar userId={line.userId} name={line.name} />
											<span className="font-medium">{line.name}</span>
										</span>
									</TableCell>
									<TableCell className="mono text-right">
										{line.sharePct != null ? (
											`${line.sharePct}%`
										) : (
											<span className="font-sans text-muted-foreground">
												{canSetShares ? "Share not set" : "Not set yet"}
											</span>
										)}
										{line.flexible && (
											<span className="ml-1 font-sans text-xs text-muted-foreground">
												flexible
											</span>
										)}
									</TableCell>
									<TableCell className="mono text-right text-muted-foreground">
										{line.agreedSeconds != null
											? budgetHours(line.agreedSeconds)
											: "—"}
									</TableCell>
									<TableCell className="mono text-right">
										{budgetHours(line.trackedSeconds)}
									</TableCell>
									<TableCell
										className={cn(
											"mono text-right",
											left != null && left < 0
												? "text-bad"
												: "text-muted-foreground",
										)}
									>
										{left != null ? budgetHours(left) : "—"}
									</TableCell>
								</TableRow>
							);
						})
					)}
				</TableBody>
			</Table>
		</section>
	);
}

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
