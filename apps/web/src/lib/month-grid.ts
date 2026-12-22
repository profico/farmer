import {
	addDaysToKey,
	endOfMonthKey,
	startOfWeekKey,
} from "@farmer/core/lib/time";

/** The whole weeks that hold the month `yyyy-MM`, as inclusive day keys. */
export const monthGridRange = (
	month: string,
	weekStartsOn: Parameters<typeof startOfWeekKey>[1],
) => {
	const monthStart = `${month}-01`;
	return {
		from: startOfWeekKey(monthStart, weekStartsOn),
		to: addDaysToKey(
			startOfWeekKey(endOfMonthKey(monthStart), weekStartsOn),
			6,
		),
	};
};
