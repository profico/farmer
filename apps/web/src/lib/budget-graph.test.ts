import { describe, expect, test } from "bun:test";

import { type BudgetSeriesLike, forecastCaption } from "./budget-graph.ts";
import type { BudgetLike } from "./budget.ts";

const HOUR = 3600;

// Ten days, four of them gone, two hours each.
const series: BudgetSeriesLike = {
	unit: "day",
	today: "2026-08-04",
	periods: Array.from({ length: 10 }, (_, i) => ({
		start: `2026-08-${String(i + 1).padStart(2, "0")}`,
		seconds: i < 4 ? 2 * HOUR : 0,
	})),
};

const usage = (used: number, budget: number): BudgetLike => ({
	cadence: "monthly",
	budgetSeconds: budget * HOUR,
	usedSeconds: used * HOUR,
	remainingSeconds: (budget - used) * HOUR,
	window: { from: "2026-08-01", to: "2026-08-10" },
});

describe("forecastCaption", () => {
	test("names the day the hours run out", () => {
		// 8 h in 4 days: 12 h left lasts 6 more days.
		expect(forecastCaption(usage(8, 20), series)).toBe(
			"12,00 h left · runs out about 10 Aug",
		);
	});

	test("says the pace finishes under the budget", () => {
		expect(forecastCaption(usage(8, 100), series)).toBe(
			"92,00 h left · on pace to finish under",
		);
	});

	test("says the hours over", () => {
		expect(forecastCaption(usage(8, 6), series)).toBe("2,00 h over");
	});
});
