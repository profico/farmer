import { formatReportHours } from "@farmer/core/lib/report-format";
import type { TrackingRow } from "@farmer/core/services";
import {
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { MenuPath } from "#/components/menu-path.tsx";
import { PersonCell } from "#/components/person-avatar.tsx";
import { StatusPill } from "#/components/status-pill.tsx";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/components/ui/alert-dialog.tsx";
import { Button } from "#/components/ui/button.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { formatDateKeyLong, formatDateKeyShort } from "#/lib/format-date.ts";
import { pingStatesQuery, trackingReportQuery } from "#/queries/compliance.ts";
import { pingEveryoneBehind, pingPerson } from "#/server/compliance.ts";

import {
	byNumber,
	byText,
	ReportTable,
	type Sort,
	toggleSort,
} from "./shared.tsx";

// Tracking (PRD 6.2, revised Sept 2026): one table, one rule. Each person's
// work + time-off against the month's hour fund prorated by the working days
// elapsed; on track, slightly behind (within the tolerance) or behind. The
// same verdicts drive the reminders, so what an admin reads here is exactly
// what a person was nudged about.
const STATUS_LABEL = {
	on_track: {
		live: "On track",
		done: "Met",
		tone: "positive",
		row: "",
	},
	slightly_behind: {
		live: "Slightly behind",
		done: "Just short",
		tone: "warning",
		row: "bg-warn/6 hover:bg-warn/10",
	},
	behind: {
		live: "Behind",
		done: "Short",
		tone: "negative",
		row: "bg-bad/6 hover:bg-bad/10",
	},
} as const;

const STATUS_RANK = { behind: 0, slightly_behind: 1, on_track: 2 } as const;

type SortKey =
	| "name"
	| "work"
	| "timeOff"
	| "total"
	| "target"
	| "delta"
	| "status";

// A person with no target has no target, no delta and no verdict, so on those
// three columns they sit at the bottom whichever way the column is sorted — a
// dash is not a small number.
const hasTarget = (r: TrackingRow) => r.targetSeconds != null;
const nullsLast = (a: TrackingRow, b: TrackingRow) =>
	Number(!hasTarget(a)) - Number(!hasTarget(b));

const COMPARE = {
	name: byText((r: TrackingRow) => r.name),
	work: byNumber((r: TrackingRow) => r.workSeconds),
	timeOff: byNumber((r: TrackingRow) => r.timeOffSeconds),
	total: byNumber((r: TrackingRow) => r.totalSeconds),
	target: byNumber((r: TrackingRow) => r.targetSeconds ?? 0),
	delta: byNumber((r: TrackingRow) => r.deltaSeconds ?? 0),
	status: byNumber((r: TrackingRow) => (r.status ? STATUS_RANK[r.status] : 3)),
} satisfies Record<SortKey, (a: TrackingRow, b: TrackingRow) => number>;

// Ahead is green, short is red, exactly on target is just the number:
// "+0" said the person was ahead by nothing, which is not a thing. Hours the
// way the accounting book writes them (1.821,50), like every report.
const Delta = ({ seconds }: { seconds: number }) => {
	if (seconds === 0) {
		return (
			<span className="text-muted-foreground">{formatReportHours(0)}</span>
		);
	}
	return (
		<span className={seconds > 0 ? "text-ok" : "text-bad"}>
			{seconds > 0 ? "+" : "−"}
			{formatReportHours(Math.abs(seconds))}
		</span>
	);
};

const DAY_MS = 24 * 60 * 60 * 1000;
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

// "3 hours ago", for a ping that is under a day old.
const hoursAgo = (at: Date, now: number) => {
	const hours = Math.floor((now - at.getTime()) / 3_600_000);
	return hours < 1 ? "just now" : relative.format(-hours, "hour");
};

const isRecent = (
	pingedAt: Date | null | undefined,
	now: number,
): pingedAt is Date => pingedAt != null && now - pingedAt.getTime() < DAY_MS;

// Asks a person who is behind to track their time, by Slack DM. Disabled for a
// day after a ping (the service refuses a second one in that time).
function PingButton({
	userId,
	pingedAt,
	now,
}: {
	userId: string;
	pingedAt: Date | null;
	now: number;
}) {
	const orgSlug = useOrgSlug();
	const queryClient = useQueryClient();
	const ping = useMutation({
		mutationFn: () => pingPerson({ data: { userId } }),
		onSuccess: () => toast.success("Ping sent on Slack"),
		onError: (error) => toast.error(error.message),
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: pingStatesQuery(orgSlug).queryKey,
			}),
	});
	const recent = isRecent(pingedAt, now);
	return (
		<Button
			variant="outline"
			disabled={recent || ping.isPending}
			onClick={() => ping.mutate()}
		>
			{recent ? `Pinged ${hoursAgo(pingedAt, now)}` : "Ping"}
		</Button>
	);
}

type Pingable = Map<string, Date | null>;

// How many people a bulk ping would reach: behind, matched to Slack and not
// pinged in the last day.
function countPingable(rows: TrackingRow[], pingable: Pingable, now: number) {
	const count = { behind: 0, slightly: 0 };
	for (const r of rows) {
		if (!pingable.has(r.userId) || isRecent(pingable.get(r.userId), now)) {
			continue;
		}
		if (r.status === "behind") count.behind += 1;
		else if (r.status === "slightly_behind") count.slightly += 1;
	}
	return count;
}

const pingSummary = (r: { sent: number; skipped: number; failed: number }) =>
	[
		`Pinged ${r.sent}`,
		r.skipped > 0 && `${r.skipped} already pinged today`,
		r.failed > 0 && `${r.failed} could not be reached`,
	]
		.filter(Boolean)
		.join(" · ");

// Pings everyone who is behind in one go, after a confirmation. The box adds
// the slightly behind; it starts ticked when nobody is plain behind.
function PingEveryoneButton({
	rows,
	pingable,
	now,
}: {
	rows: TrackingRow[];
	pingable: Pingable;
	now: number;
}) {
	const orgSlug = useOrgSlug();
	const queryClient = useQueryClient();
	const [open, setOpen] = useState(false);
	const [include, setInclude] = useState<boolean | null>(null);
	const { behind, slightly } = countPingable(rows, pingable, now);
	const includeSlightly = slightly > 0 && (include ?? behind === 0);
	const total = behind + (includeSlightly ? slightly : 0);
	const ping = useMutation({
		mutationFn: () =>
			pingEveryoneBehind({
				data: { includeSlightlyBehind: includeSlightly },
			}),
		onSuccess: (result) => {
			const message = pingSummary(result);
			if (result.sent === 0 && result.failed > 0) toast.error(message);
			else toast.success(message);
		},
		onError: (error) => toast.error(error.message),
		onSettled: () =>
			queryClient.invalidateQueries({
				queryKey: pingStatesQuery(orgSlug).queryKey,
			}),
	});
	if (behind + slightly === 0) return null;
	return (
		<>
			<Button
				variant="outline"
				disabled={ping.isPending}
				onClick={() => setOpen(true)}
			>
				Ping everyone behind ({behind || slightly})
			</Button>
			<AlertDialog
				open={open}
				onOpenChange={(next) => {
					setOpen(next);
					if (!next) setInclude(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Ping {total} people on Slack?</AlertDialogTitle>
						<AlertDialogDescription>
							Sends a Slack message to each person who is behind. Skips anyone
							pinged in the last 24 hours.
						</AlertDialogDescription>
					</AlertDialogHeader>
					{slightly > 0 && (
						<label className="flex cursor-pointer items-center gap-2 text-sm">
							<input
								type="checkbox"
								className="accent-primary"
								checked={includeSlightly}
								onChange={(e) => setInclude(e.target.checked)}
							/>
							Include slightly behind ({slightly})
						</label>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={total === 0 || ping.isPending}
							onClick={() => {
								ping.mutate();
								setOpen(false);
								setInclude(null);
							}}
						>
							Ping {total}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

/**
 * The Ping column's cell renderer and the data behind it, or null when the
 * column is hidden.
 *
 * Who can be pinged: matched to Slack, in the caller's scope. The list is empty
 * when Slack is not connected, which hides the column. The server judges only
 * the org's current month, so the column shows for that month only. The states
 * refetch every few minutes, and `dataUpdatedAt` is the clock for the
 * cooldown, so the button enables again after the 24 hours end.
 */
function usePingCell(year: number, month: number, complete: boolean) {
	const orgSlug = useOrgSlug();
	const { data: states, dataUpdatedAt } = useQuery(pingStatesQuery(orgSlug));
	const pingable = new Map(
		(states?.people ?? []).map((p) => [p.userId, p.pingedAt]),
	);
	const show =
		pingable.size > 0 &&
		!complete &&
		states?.year === year &&
		states?.month === month;
	if (!show) return null;
	const cell = (r: TrackingRow) => {
		const behind = r.status === "behind" || r.status === "slightly_behind";
		const pingedAt = pingable.get(r.userId);
		return (
			<div key="ping" className="flex justify-end">
				{behind && pingedAt !== undefined && (
					<PingButton
						userId={r.userId}
						pingedAt={pingedAt}
						now={dataUpdatedAt}
					/>
				)}
			</div>
		);
	};
	return { cell, pingable, now: dataUpdatedAt };
}

export function ComplianceTab({
	year,
	month,
}: {
	year: number;
	month: number;
}) {
	const orgSlug = useOrgSlug();
	const { data } = useSuspenseQuery(
		trackingReportQuery(orgSlug, { year, month }),
	);
	const ping = usePingCell(year, month, data.complete);
	// The report arrives worst first (status, then the biggest shortfall);
	// that stays the default, and any column can take over — the delta column
	// is the one people asked for, to find who is furthest ahead or behind.
	const [sort, setSort] = useState<Sort<SortKey>>({ key: "status", dir: 1 });
	const onSort = (key: SortKey, numeric: boolean) =>
		setSort((current) => toggleSort(current, key, numeric));
	const rows = [...data.rows].sort(
		(a, b) =>
			(sort.key === "target" || sort.key === "delta" || sort.key === "status"
				? nullsLast(a, b)
				: 0) ||
			COMPARE[sort.key](a, b) * sort.dir ||
			(a.deltaSeconds ?? 0) - (b.deltaSeconds ?? 0) ||
			a.name.localeCompare(b.name, "hr"),
	);

	const counts = { behind: 0, slightly_behind: 0, on_track: 0 };
	for (const r of data.rows) if (r.status) counts[r.status] += 1;

	return (
		<div>
			{/* The three numbers the table is read against, before the table. */}
			<div className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3">
				<div>
					<div className="eyebrow">Hour fund</div>
					<div className="mono mt-1 text-lg">
						{data.fundSeconds == null
							? "—"
							: formatReportHours(data.fundSeconds)}
					</div>
					{data.fundSeconds == null && (
						<div className="text-xs text-muted-foreground">
							Not set. <MenuPath steps={["Settings", "Hour fund"]} />.
						</div>
					)}
				</div>
				<div>
					<div className="eyebrow">Target so far</div>
					<div className="mono mt-1 text-lg">
						{data.targetSeconds == null
							? "—"
							: formatReportHours(data.targetSeconds)}
					</div>
					<div className="text-xs text-muted-foreground">
						{data.workingDaysElapsed} of {data.workingDaysInMonth} working days
						{data.complete
							? ""
							: ` before today · as of ${formatDateKeyLong(data.asOf)}`}
					</div>
				</div>
				<div>
					<div className="eyebrow">People</div>
					<div className="mono mt-1 text-lg">{data.rows.length}</div>
					<div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
						<span>{counts.behind} behind</span>
						<span>{counts.slightly_behind} slightly</span>
						<span>{counts.on_track} on track</span>
					</div>
				</div>
			</div>

			<ReportTable
				headers={[
					{ label: "Person", sortKey: "name" },
					{ label: "Work", sortKey: "work", numeric: true },
					{ label: "Time-off", sortKey: "timeOff", numeric: true },
					{ label: "Total", sortKey: "total", numeric: true },
					{ label: "Target so far", sortKey: "target", numeric: true },
					{ label: "Δ", sortKey: "delta", numeric: true },
					{ label: "Status", sortKey: "status" },
					...(ping ? [{ label: "Ping" }] : []),
				]}
				sort={sort}
				onSort={onSort}
				actions={
					ping && (
						<PingEveryoneButton
							rows={data.rows}
							pingable={ping.pingable}
							now={ping.now}
						/>
					)
				}
				rows={rows.map((r) => {
					const label = r.status ? STATUS_LABEL[r.status] : null;
					return {
						key: r.userId,
						className: label?.row,
						cells: [
							<PersonCell key="person" userId={r.userId} name={r.name} />,
							formatReportHours(r.workSeconds),
							r.timeOffSeconds > 0 ? formatReportHours(r.timeOffSeconds) : "—",
							formatReportHours(r.totalSeconds),
							<div key="target">
								{r.targetSeconds == null
									? "—"
									: formatReportHours(r.targetSeconds)}
								{r.owedFrom && (
									<div className="font-sans text-xs text-muted-foreground">
										From {formatDateKeyShort(r.owedFrom)}
									</div>
								)}
							</div>,
							r.deltaSeconds == null ? (
								"—"
							) : (
								<Delta key="delta" seconds={r.deltaSeconds} />
							),
							label ? (
								<StatusPill key="status" tone={label.tone}>
									{data.complete ? label.done : label.live}
								</StatusPill>
							) : (
								<span key="status" className="text-xs text-muted-foreground">
									No target
								</span>
							),
							...(ping ? [ping.cell(r)] : []),
						],
						searchFields: [r.name, r.memberType],
					};
				})}
				empty="Nobody to track this month."
			/>

			<p className="mt-6 max-w-[72ch] text-sm text-muted-foreground">
				<span className="font-medium text-foreground">
					How it's calculated.
				</span>{" "}
				Target so far: the month's{" "}
				<MenuPath steps={["Settings", "Hour fund"]} /> spread over working days
				up to yesterday. Total is work plus time off. Slightly behind: within{" "}
				{data.tolerancePct}% of target (
				<MenuPath steps={["Settings", "Organization"]} />
				). Hourly people need expected hours for a target.
			</p>
		</div>
	);
}
