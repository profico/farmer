import { describe, expect, test } from "bun:test";

import {
	type BudgetSeriesLike,
	burnUpDrawing,
	elapsedShare,
	evenPace,
	forecastCaption,
	rateDrawing,
} from "./budget-graph.ts";
import type { BudgetLike } from "./budget.ts";
import { GRAPH_W } from "./graph-strip.ts";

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

// Four weeks from Monday 3 Aug. Today is Tuesday: 4 h in 2 days.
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

describe("a period that is not over", () => {
	test("counts the current week by the days that have passed", () => {
		// 2 h a day: 16 h left run out on 12 Aug, not after the window.
		expect(forecastCaption(usage(4, 20), weekly)).toBe(
			"16,00 h left · runs out about 12 Aug",
		);
		expect(elapsedShare(weekly)).toBeCloseTo(2 / 7);
	});

	test("the dashed line starts today and crosses the ceiling on the caption date", () => {
		// 24 h budget: 20 h left at 2 h a day run out on 14 Aug.
		const u = usage(4, 24);
		expect(forecastCaption(u, weekly)).toContain("runs out about 14 Aug");
		const { forecast, ceilingY } = burnUpDrawing(u, weekly);
		if (!forecast) throw new Error("no forecast");
		// The line starts at the end of today, 2 of 28 days in.
		expect(forecast.x1).toBeCloseTo((2 / 28) * GRAPH_W);
		const t = (forecast.y1 - ceilingY) / (forecast.y1 - forecast.y2);
		const crossDay =
			((forecast.x1 + t * (forecast.x2 - forecast.x1)) / GRAPH_W) * 28;
		// The end of 14 Aug is 12 days after 3 Aug.
		expect(crossDay).toBeCloseTo(12);
	});

	test("puts the today line at today", () => {
		expect(rateDrawing(usage(4, 24), weekly).todayX).toBeCloseTo(
			(2 / 28) * GRAPH_W,
		);
	});
});

// A 15 March anniversary: periods of 17 days first and 42 days last.
const yearlyStarts = [
	"2026-03-15",
	...Array.from({ length: 11 }, (_, i) => {
		const m = ((i + 3) % 12) + 1;
		return `${i + 3 >= 12 ? 2027 : 2026}-${String(m).padStart(2, "0")}-01`;
	}),
];
const yearly = (today: string): BudgetSeriesLike => ({
	unit: "month",
	today,
	end: "2027-03-14",
	scheduleEnd: "2027-03-14",
	periods: yearlyStarts.map((start) => week(start)),
});

describe("a yearly window with a mid-month anniversary", () => {
	test("lets the last period run to the end of the window", () => {
		expect(yearlyStarts.at(-1)).toBe("2027-02-01");
		// 38 of the 42 days from 1 Feb to 14 Mar, after 11 whole periods.
		expect(elapsedShare(yearly("2027-03-10"))).toBeCloseTo(11 + 38 / 42);
	});

	test("forecasts in days, not in periods", () => {
		// 10 h in the 17 days to 31 Mar: 90 h last 153 more days.
		expect(forecastCaption(usage(10, 100), yearly("2026-03-31"))).toBe(
			"90,00 h left · runs out about 31 Aug",
		);
	});

	test("weights the even pace by the days of each period", () => {
		const s = yearly("2026-08-15");
		const u = usage(0, 365);
		expect(evenPace(u, s, 0)).toBe(17 * HOUR);
		expect(evenPace(u, s, 11)).toBe(42 * HOUR);
	});
});

describe("evenPace", () => {
	test("uses the planned schedule when the delivery date is past", () => {
		const late: BudgetSeriesLike = {
			unit: "week",
			today: "2026-02-20",
			end: "2026-02-22",
			scheduleEnd: "2026-01-25",
			// The seven weeks the service makes up to the end of the window.
			periods: [
				"01-05",
				"01-12",
				"01-19",
				"01-26",
				"02-02",
				"02-09",
				"02-16",
			].map((d) => week(`2026-${d}`)),
		};
		// Three weeks fill the schedule, so each week is a third.
		expect(evenPace(usage(0, 30), late, 0)).toBe(10 * HOUR);
	});
});
