import { expect, test } from "bun:test";

import { type TodoItem, todoRow } from "./todo";

const item = (patch: Partial<TodoItem>): TodoItem => ({
	id: "x",
	kind: "short-day",
	priority: "low",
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

test("a level of a newer server reads as low", () => {
	expect(row({ kind: "budget", priority: "high" })?.priority).toBe("high");
	expect(row({ kind: "budget", priority: "urgent" })?.priority).toBe("low");
});

test("a kind of a newer server is skipped", () => {
	expect(row({ kind: "approve-period" })).toBeNull();
});
