import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { myDaySecondsQuery, myTargetsQuery } from "#/queries/compliance.ts";

/** What decides if a day of the caller is short, for `weekDayMarks`. Null while
 *  it loads. A past month keeps the figure it had. */
export function useDayRule({
	orgSlug,
	today,
	dates,
}: {
	orgSlug: string;
	today: string;
	dates: readonly string[];
}) {
	const { data: targets } = useQuery({
		...myTargetsQuery(orgSlug, today),
		placeholderData: keepPreviousData,
	});
	const months = [...new Set(dates.map((date) => date.slice(0, 7)))];
	const { data: daySecondsByMonth } = useQuery(
		myDaySecondsQuery(orgSlug, months),
	);
	if (!targets || !daySecondsByMonth) return null;
	const { daySeconds, tolerancePct, firstDay } = targets;
	return { daySeconds, daySecondsByMonth, tolerancePct, firstDay };
}

export type DayRule = NonNullable<ReturnType<typeof useDayRule>>;
