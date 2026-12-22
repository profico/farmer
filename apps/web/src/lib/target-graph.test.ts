import { describe, expect, test } from "bun:test";

import { type DayRow, monthDrawing, weekDrawing } from "./target-graph.ts";

const H = 3600;

// Mon 2026-04-13 to Sun 2026-04-19.
const week = (logged: number[]): DayRow[] =>
	logged.map((h, i) => ({
		date: `2026-04-${13 + i}`,
		workingDay: i < 5,
		loggedSeconds: h * H,
		monthDueSeconds: null,
	}));

describe("weekDrawing", () => {
	test("only a past day under the target is short", () => {
		// Wed is today. Mon is short and nothing makes it up; Tue is a full day.
		const d = weekDrawing(week([2, 8, 1, 0, 0, 0, 0]), "2026-04-15", 8 * H);
		expect(d?.bars.map((b) => b.short)).toEqual([
			true,
			false,
			false,
			false,
			false,
			false,
			false,
		]);
		expect(d?.bars.map((b) => b.future)).toEqual([
			false,
			false,
			false,
			true,
			true,
			true,
			true,
		]);
		expect(d?.targets).toHaveLength(5);
		expect(d?.todayX).toBeCloseTo((3 / 7) * 400);
	});

	test("a day before the first day has no target", () => {
		const d = weekDrawing(
			week([0, 0, 8, 0, 0, 0, 0]),
			"2026-04-16",
			8 * H,
			undefined,
			"2026-04-15",
		);
		expect(d?.targets).toHaveLength(3);
		expect(d?.bars.some((b) => b.short)).toBe(false);
	});

	test("a day the week made up for is not short", () => {
		const d = weekDrawing(week([4, 12, 0, 0, 0, 0, 0]), "2026-04-15", 8 * H);
		expect(d?.bars.some((b) => b.short)).toBe(false);
	});
});

describe("a target of 0 h", () => {
	test("draws no week graph, with or without hours", () => {
		expect(
			weekDrawing(week([0, 0, 0, 0, 0, 0, 0]), "2026-04-15", 0),
		).toBeNull();
		expect(
			weekDrawing(week([2, 0, 0, 0, 0, 0, 0]), "2026-04-15", 0),
		).toBeNull();
	});

	test("draws no month graph", () => {
		const days: DayRow[] = [1, 2].map((day) => ({
			date: `2026-04-0${day}`,
			workingDay: true,
			loggedSeconds: 0,
			monthDueSeconds: 0,
		}));
		expect(monthDrawing(days, "2026-04-02")).toBeNull();
	});
});

describe("monthDrawing", () => {
	const month = (target: number | null): DayRow[] =>
		[1, 2, 3, 4].map((day) => ({
			date: `2026-04-0${day}`,
			workingDay: true,
			loggedSeconds: 2 * H,
			monthDueSeconds: target == null ? null : target * (day / 4) * H,
		}));

	test("the logged line stops at today and the due curve does not", () => {
		const d = monthDrawing(month(8), "2026-04-02");
		expect(d?.logged).toEqual([2 * H, 4 * H]);
		expect(d?.due.split(" ")).toHaveLength(4);
		expect(d?.line.split(" ")).toHaveLength(2);
	});

	test("no target, no drawing", () => {
		expect(monthDrawing(month(null), "2026-04-02")).toBeNull();
	});
});
