import { describe, expect, test } from "bun:test";

import {
	type BudgetLike,
	budgetLeftLine,
	budgetTone,
	budgetWindowLabel,
} from "./budget.ts";

const usage = (over: Partial<BudgetLike>): BudgetLike => ({
	cadence: "total",
	budgetSeconds: 600 * 3600,
	usedSeconds: 412 * 3600,
	remainingSeconds: 188 * 3600,
	window: { from: "0001-01-01", to: "2026-12-19" },
	...over,
});

describe("budget helpers", () => {
	test("the tone follows the share left", () => {
		expect(budgetTone(usage({}))).toBe("ok");
		expect(budgetTone(usage({ remainingSeconds: 121 * 3600 }))).toBe("ok");
		expect(budgetTone(usage({ remainingSeconds: 119 * 3600 }))).toBe("warn");
		expect(budgetTone(usage({ remainingSeconds: -12 * 3600 }))).toBe("bad");
	});

	test("the entry line names the window and the overrun", () => {
		expect(budgetLeftLine(usage({}))).toBe("All time: 188,00 h left");
		expect(budgetLeftLine(usage({ cadence: "monthly" }))).toBe(
			"188,00 h left this month",
		);
		expect(budgetLeftLine(usage({ remainingSeconds: -12 * 3600 }))).toBe(
			"12,00 h over budget",
		);
	});

	test("the window label", () => {
		expect(budgetWindowLabel(usage({}))).toBe("All time");
		expect(
			budgetWindowLabel(
				usage({
					cadence: "monthly",
					window: { from: "2026-12-01", to: "2026-12-31" },
				}),
			),
		).toBe("December 2026");
		expect(
			budgetWindowLabel(
				usage({
					cadence: "yearly",
					window: { from: "2026-03-03", to: "2027-03-02" },
				}),
			),
		).toBe("Since 3 Mar 2026");
	});
});
