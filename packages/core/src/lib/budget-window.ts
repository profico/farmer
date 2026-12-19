import {
	addDaysToKey,
	addYearsToKey,
	endOfMonthKey,
	startOfMonthKey,
} from "./time";

export type BudgetCadence = "total" | "monthly" | "yearly";

export type BudgetWindow = { from: string; to: string };

/** The earliest day a `total` window reaches back to. */
export const BUDGET_EPOCH = "0001-01-01";

/** The budget window that holds `today`.
 *
 *  `anchor` is the day a `yearly` window counts from: the project's start date,
 *  else the day it was created. A `total` window ends today. */
export const budgetWindow = (
	cadence: BudgetCadence,
	today: string,
	anchor: string,
): BudgetWindow => {
	if (cadence === "total") return { from: BUDGET_EPOCH, to: today };
	if (cadence === "monthly") {
		return { from: startOfMonthKey(today), to: endOfMonthKey(today) };
	}
	let years = Number(today.slice(0, 4)) - Number(anchor.slice(0, 4));
	// The anniversary of this year may still be ahead.
	if (addYearsToKey(anchor, years) > today) years -= 1;
	// A start date in the future: the first year is the window.
	years = Math.max(years, 0);
	return {
		from: addYearsToKey(anchor, years),
		to: addDaysToKey(addYearsToKey(anchor, years + 1), -1),
	};
};
