import { queryOptions } from "@tanstack/react-query";

import {
	getMyDays,
	getMyMonthPace,
	getMyTargets,
	getPingStates,
	getTrackingReport,
} from "#/server/compliance.ts";

import { queryKeys } from "./keys.ts";

export const trackingReportQuery = (
	org: string,
	input: { year: number; month: number },
) =>
	queryOptions({
		queryKey: [
			...queryKeys(org).compliance,
			"tracking",
			input.year,
			input.month,
		],
		queryFn: () => getTrackingReport({ data: input }),
	});

export const pingStatesQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).compliance, "ping-states"],
		queryFn: () => getPingStates(),
		// A tab left open must see a cooldown end and a month change.
		refetchInterval: 5 * 60 * 1000,
	});

// In the TIME-ENTRIES family, not the compliance one the service belongs to:
// the figure is a function of the caller's own entries, and every one of the
// thirteen places that saves an entry already marks that family stale. Keyed
// under compliance it went stale on the very screen the entry was saved on —
// "3:30" in the week strip beside "2,00" in the targets above it — until a
// reload. Fund, holiday and tolerance edits are settings-page rarities; those
// refetch on the next open.
//
// The key names the day the caller is looking at. The server reads its own
// clock for the verdicts, so the day is not sent. It only makes the figure a
// new query when the day changes, instead of a verdict from yesterday.
export const myTargetsQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "my-targets", today],
		queryFn: () => getMyTargets(),
	});

// The graphs under the timesheet's target tiles. Same family as the targets,
// so a saved entry redraws them with the figures.
export const myDaysQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "my-days", today],
		queryFn: () => getMyDays(),
	});

// The month tile's pace line and the projects list beside it. Under the same
// time-entries root as `myTargetsQuery`, so every save that refreshes the
// targets refreshes this one.
export const myMonthPaceQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "my-month-pace", today],
		queryFn: () => getMyMonthPace(),
	});
