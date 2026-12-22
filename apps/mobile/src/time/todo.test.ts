import { expect, test } from "bun:test";

import { type TodoItem, todoRow } from "./todo";

const item = (patch: Partial<TodoItem>): TodoItem => ({
	id: "x",
	kind: "short-day",
	date: null,
	project: { id: "p", name: "Project A", code: null, icon: null },
	seconds: 3600,
	people: null,
	usedPct: null,
	...patch,
});
const row = (patch: Partial<TodoItem>) => todoRow(item(patch), (d) => d);

test("a short day opens the day", () => {
	expect(row({ date: "2026-12-16", project: null })?.target).toEqual({
		to: "day",
		date: "2026-12-16",
	});
});

test("a budget that is over is red, one that is not is a warning", () => {
	expect(row({ kind: "budget", seconds: -3600 })?.tone).toBe("bad");
	expect(row({ kind: "budget", seconds: 3600 })?.tone).toBe("warning");
});

test("a kind of a newer server is skipped", () => {
	expect(row({ kind: "approve-period" })).toBeNull();
});
