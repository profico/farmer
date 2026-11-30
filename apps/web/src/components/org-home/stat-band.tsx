import { formatReportHours } from "@farmer/core/lib/report-format";
import type { PeriodTarget } from "@farmer/core/services";
import type { ReactNode } from "react";

import { StatusPill } from "#/components/status-pill.tsx";
import { TARGET_STATUS, OvertimeOf, TargetGap } from "#/components/targets.tsx";
import { Of, StatTile, StatTiles } from "#/components/ui/stat-tile.tsx";
import { groupByProject } from "#/lib/org-home.ts";

import { MonthPace, TodayBar, TodayLegend } from "./stat-visuals.tsx";

type GroupableEntry = Parameters<typeof groupByProject>[0][number];

function TodayTile({
	daySeconds,
	todayTotal,
	entries,
}: {
	daySeconds: number;
	todayTotal: number;
	entries: readonly GroupableEntry[];
}) {
	const { groups, noProjectSeconds } = groupByProject(entries);
	return (
		<StatTile
			label="Today"
			aside={
				daySeconds > 0 &&
				(todayTotal < daySeconds ? (
					<StatusPill tone="accent">
						{formatReportHours(daySeconds - todayTotal)} to go
					</StatusPill>
				) : (
					<StatusPill tone="positive">Reached</StatusPill>
				))
			}
			value={
				<>
					{formatReportHours(todayTotal)}
					{daySeconds > 0 && <Of>/ {formatReportHours(daySeconds)}</Of>}
				</>
			}
			visual={
				<TodayBar
					groups={groups}
					noProjectSeconds={noProjectSeconds}
					daySeconds={daySeconds}
				/>
			}
			caption={
				<TodayLegend groups={groups} noProjectSeconds={noProjectSeconds} />
			}
		/>
	);
}

function WeekTile({
	week,
	weekTotal,
	weekTrack,
}: {
	week: PeriodTarget;
	weekTotal: number;
	weekTrack: ReactNode;
}) {
	const weekStatus = week.status;
	return (
		<StatTile
			label="This week"
			visual={weekTrack}
			aside={
				weekStatus && (
					<StatusPill tone={TARGET_STATUS[weekStatus].tone}>
						{TARGET_STATUS[weekStatus].label}
					</StatusPill>
				)
			}
			value={
				<>
					{formatReportHours(weekTotal)}
					{week.targetSeconds != null && (
						<Of>/ {formatReportHours(week.targetSeconds)}</Of>
					)}
					<OvertimeOf period={week} />
				</>
			}
			caption={<TargetGap period={week} />}
		/>
	);
}

function MonthTile({
	month,
	deltas,
}: {
	month: PeriodTarget;
	deltas: readonly number[];
}) {
	const monthStatus = month.status;
	return (
		<StatTile
			label="This month"
			aside={
				monthStatus && (
					<StatusPill tone={TARGET_STATUS[monthStatus].tone}>
						{TARGET_STATUS[monthStatus].label}
					</StatusPill>
				)
			}
			visual={<MonthPace deltas={deltas} />}
			value={
				<>
					{formatReportHours(month.totalSeconds)}
					{month.targetSeconds != null && (
						<Of>/ {formatReportHours(month.targetSeconds)}</Of>
					)}
					<OvertimeOf period={month} />
				</>
			}
			caption={
				<>
					<TargetGap period={month} /> · {month.workingDaysElapsed} of{" "}
					{month.workingDays} working days done
				</>
			}
		/>
	);
}

/** Today, the week and the month, in that order: the horizon widens left
 *  to right, the full width of the page. */
export function OrgHomeStatBand({
	daySeconds,
	week,
	month,
	todayTotal,
	todayEntries,
	weekTotal,
	weekTrack,
	monthDeltas,
}: {
	daySeconds: number;
	week: PeriodTarget;
	month: PeriodTarget;
	todayTotal: number;
	todayEntries: readonly GroupableEntry[];
	weekTotal: number;
	weekTrack: ReactNode;
	monthDeltas: readonly number[];
}) {
	return (
		<StatTiles columns={3}>
			<TodayTile
				daySeconds={daySeconds}
				todayTotal={todayTotal}
				entries={todayEntries}
			/>
			<WeekTile week={week} weekTotal={weekTotal} weekTrack={weekTrack} />
			<MonthTile month={month} deltas={monthDeltas} />
		</StatTiles>
	);
}
