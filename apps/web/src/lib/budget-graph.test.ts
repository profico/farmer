import { describe, expect, test } from "bun:test";

import {
	type BudgetSeriesLike,
	elapsedShare,
	evenPace,
	forecastCaption,
} from "./budget-graph.ts";
import type { BudgetLike } from "./budget.ts";

const HOUR = 3600;

// Ten days, four of them gone, two hours each.
const series: BudgetSeriesLike = {
	unit: "day",
	today: "2026-08-04",
	end: "2026-08-10",
	scheduleEnd: "2026-08-10",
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

const week = (start: string, seconds = 0) => ({ start, seconds });

describe("a period that is not over", () => {
	test("counts the current week by the days that have passed", () => {
		// Monday and Tuesday of a four week budget: 4 h in 2 of 7 days is
		// 14 h a week, so 16 h left run out on 12 Aug, not after the window.
		const weekly: BudgetSeriesLike = {
			unit: "week",
			today: "2026-08-04",
			end: "2026-08-30",
			scheduleEnd: "2026-08-30",
			periods: [
				week("2026-08-03", 4 * HOUR),
				week("2026-08-10"),
				week("2026-08-17"),
				week("2026-08-24"),
			],
		};
		expect(forecastCaption(usage(4, 20), weekly)).toBe(
			"16,00 h left · runs out about 12 Aug",
		);
		expect(elapsedShare(weekly)).toBeCloseTo(2 / 7);
	});

	test("lets the last yearly period run to the end of the window", () => {
		const starts = [
			"2026-03-15",
			...Array.from({ length: 11 }, (_, i) => {
				const m = ((i + 3) % 12) + 1;
				return `${i + 3 >= 12 ? 2027 : 2026}-${String(m).padStart(2, "0")}-01`;
			}),
		];
		const yearly: BudgetSeriesLike = {
			unit: "month",
			today: "2027-03-10",
			end: "2027-03-14",
			scheduleEnd: "2027-03-14",
			periods: starts.map((start) => week(start)),
		};
		expect(starts.at(-1)).toBe("2027-02-01");
		// 38 of the 42 days from 1 Feb to 14 Mar, after 11 whole periods.
		expect(elapsedShare(yearly)).toBeCloseTo(11 + 38 / 42);
	});
});

describe("evenPace", () => {
	test("uses the planned schedule when the delivery date is past", () => {
		const late: BudgetSeriesLike = {
			unit: "week",
			today: "2026-02-20",
			end: "2026-02-22",
			scheduleEnd: "2026-01-21",
			periods: ["01-05", "01-12", "01-19", "01-26", "02-02", "02-09"].map((d) =>
				week(`2026-${d}`),
			),
		};
		// Three weeks start on or before the delivery date.
		expect(evenPace(usage(0, 30), late)).toBe(10 * HOUR);
	});
});
