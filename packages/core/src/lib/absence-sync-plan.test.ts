import { describe, expect, test } from "bun:test";

import { type AbsenceSyncPlan, recheckPlan } from "./absence-sync-plan";

const entry = (userId: string, date: string, seconds = 28800) => ({
	userId,
	date,
	absenceIoId: "a1",
	taskId: "t1",
	description: "",
	durationSeconds: seconds,
});

const plan = (parts: Partial<AbsenceSyncPlan>): AbsenceSyncPlan => ({
	add: [],
	change: [],
	remove: [],
	replaceManual: [],
	heldBack: [],
	unmatched: [],
	...parts,
});

describe("recheckPlan", () => {
	test("holds back a day that filled up after the plan was made", () => {
		const checked = recheckPlan(
			plan({
				add: [entry("u1", "2026-06-03"), entry("u1", "2026-06-04")],
				replaceManual: [{ id: "m1", userId: "u1", date: "2026-06-03" }],
			}),
			{
				lockedThrough: null,
				workedSeconds: new Map([["u1|2026-06-03", 20 * 3600]]),
			},
		);
		expect(checked.add.map((row) => row.date)).toEqual(["2026-06-04"]);
		expect(checked.replaceManual).toEqual([]);
		expect(checked.heldBack).toEqual([
			{ userId: "u1", date: "2026-06-03", why: "day_full" },
		]);
	});

	test("holds back a day that a lock covers now, removals included", () => {
		const checked = recheckPlan(
			plan({
				change: [{ id: "c1", ...entry("u1", "2026-06-03") }],
				remove: [
					{ id: "r1", userId: "u1", date: "2026-06-03" },
					{ id: "r2", userId: "u1", date: "2026-07-01" },
				],
			}),
			{ lockedThrough: "2026-06-30", workedSeconds: new Map() },
		);
		expect(checked.change).toEqual([]);
		expect(checked.remove.map((row) => row.id)).toEqual(["r2"]);
		expect(checked.heldBack).toEqual([
			{ userId: "u1", date: "2026-06-03", why: "locked_month" },
		]);
	});

	test("leaves a plan that still fits as it is", () => {
		const original = plan({ add: [entry("u1", "2026-06-03")] });
		expect(
			recheckPlan(original, { lockedThrough: null, workedSeconds: new Map() }),
		).toEqual(original);
	});
});
