import { shortSecondsByDay } from "@farmer/core/lib/day-marks";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { myTargetsQuery } from "#/queries/compliance.ts";

/** The missing seconds of each short day, by the rule of the week strip.
 *  Empty while the targets load, and for a person with no target. */
export function useShortDays({
	orgSlug,
	today,
	dates,
	entries,
	holidays,
}: {
	orgSlug: string;
	today: string;
	/** Whole weeks, in order. */
	dates: readonly string[];
	entries: readonly { date: string; durationSeconds: number }[];
	holidays: ReadonlyMap<string, string>;
}): ReadonlyMap<string, number> {
	const { data: targets } = useQuery({
		...myTargetsQuery(orgSlug, today),
		placeholderData: keepPreviousData,
	});
	if (targets?.week.targetSeconds == null) return new Map();
	const secondsByDay = new Map<string, number>();
	for (const { date, durationSeconds } of entries) {
		secondsByDay.set(date, (secondsByDay.get(date) ?? 0) + durationSeconds);
	}
	return shortSecondsByDay({
		dates,
		firstDay: targets.firstDay,
		tolerancePct: targets.tolerancePct,
		secondsByDay,
		holidays,
		today,
		daySeconds: targets.daySeconds,
	});
}
