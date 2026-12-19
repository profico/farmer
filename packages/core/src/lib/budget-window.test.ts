import { describe, expect, test } from "bun:test";

import { budgetWindow } from "./budget-window";
import { addYearsToKey } from "./time";

describe("budgetWindow", () => {
	test("total runs from the first day to today", () => {
		expect(budgetWindow("total", "2026-08-15", "2025-01-01")).toEqual({
			from: "0001-01-01",
			to: "2026-08-15",
		});
	});

	test("monthly is the calendar month of today", () => {
		expect(budgetWindow("monthly", "2026-02-10", "2025-01-01")).toEqual({
			from: "2026-02-01",
			to: "2026-02-28",
		});
	});

	test("yearly starts on the latest anniversary", () => {
		expect(budgetWindow("yearly", "2026-08-15", "2025-03-15")).toEqual({
			from: "2026-03-15",
			to: "2027-03-14",
		});
	});

	test("yearly keeps the old window until the anniversary day", () => {
		expect(budgetWindow("yearly", "2026-03-14", "2025-03-15")).toEqual({
			from: "2025-03-15",
			to: "2026-03-14",
		});
		expect(budgetWindow("yearly", "2026-03-15", "2025-03-15").from).toBe(
			"2026-03-15",
		);
	});

	test("yearly with a start date in the future is the first year", () => {
		expect(budgetWindow("yearly", "2026-08-15", "2027-01-10")).toEqual({
			from: "2027-01-10",
			to: "2028-01-09",
		});
	});

	test("a 29 February anchor gives windows with no gap and no overlap", () => {
		const first = budgetWindow("yearly", "2025-02-27", "2024-02-29");
		const second = budgetWindow("yearly", "2025-02-28", "2024-02-29");
		expect(first.to).toBe("2025-02-27");
		expect(second.from).toBe("2025-02-28");
	});
});

describe("addYearsToKey", () => {
	test("moves 29 February to 28 February in a common year", () => {
		expect(addYearsToKey("2024-02-29", 1)).toBe("2025-02-28");
		expect(addYearsToKey("2024-02-29", 4)).toBe("2028-02-29");
	});
});
