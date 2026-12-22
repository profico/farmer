import { shortSecondsByDay } from "@farmer/core/lib/day-marks";

import { useDayRule } from "#/hooks/use-day-rule.ts";

/** The missing seconds of each short day, by the rule of the week strip.
 *  Empty while the rule loads. */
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
	const rule = useDayRule({ orgSlug, today, dates });
	if (!rule) return new Map();
	const secondsByDay = new Map<string, number>();
	for (const { date, durationSeconds } of entries) {
		secondsByDay.set(date, (secondsByDay.get(date) ?? 0) + durationSeconds);
	}
	return shortSecondsByDay({ ...rule, dates, secondsByDay, holidays, today });
}
