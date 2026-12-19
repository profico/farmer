import { expect, test } from "bun:test";

import {
	arrangeEntries,
	type CommandEntry,
	moveIndex,
	scopedEntries,
} from "./command-bar.ts";

const entry = (
	id: string,
	group: CommandEntry["group"],
	...fields: string[]
): CommandEntry => ({ id, group, fields });

const entries = [
	entry("p1", "Projects", "Website", "AW", "Client One"),
	entry("p2", "Projects", "App", "AP", "Client Two"),
	entry("c1", "Clients", "Client One"),
	entry("u1", "People", "Ana"),
	entry("g1", "Pages", "Time"),
];

const ids = (query: string, expanded?: Set<string>) =>
	arrangeEntries(entries, query, expanded).shown.map((e) => e.id);

test("an empty query shows the pages, then a few projects", () => {
	expect(ids("  ")).toEqual(["g1", "p1", "p2"]);
});

test("a query matches name, code and client in group order", () => {
	expect(ids("client one")).toEqual(["p1", "c1"]);
	expect(ids("ap")).toEqual(["p2"]);
});

test("prefix beats word start beats substring; archived goes last", () => {
	const rows = [
		entry("sub", "Projects", "Webapp"),
		entry("word", "Projects", "Big app"),
		entry("pre", "Projects", "App"),
		{ ...entry("old", "Projects", "App old"), archived: true },
	];
	expect(arrangeEntries(rows, "app").shown.map((e) => e.id)).toEqual([
		"pre",
		"word",
		"sub",
		"old",
	]);
});

test("keywords find an entry", () => {
	const rows: CommandEntry[] = [
		{ ...entry("t", "Actions", "Switch to dark mode"), keywords: ["theme"] },
	];
	expect(arrangeEntries(rows, "theme").shown.map((e) => e.id)).toEqual(["t"]);
});

test("a project page needs the project and one more word", () => {
	const rows: CommandEntry[] = [
		{
			...entry("sub", "Project pages", "Website team", "AW team"),
			own: ["Website", "AW"],
			parentId: "p1",
		},
	];
	const found = (query: string) =>
		arrangeEntries(rows, query).shown.map((e) => e.id);
	expect(found("")).toEqual([]);
	expect(found("website")).toEqual([]);
	expect(found("team")).toEqual([]);
	expect(found("website team")).toEqual(["sub"]);
	expect(found("aw team")).toEqual(["sub"]);
	expect(scopedEntries(rows, "p1", "").map((e) => e.id)).toEqual(["sub"]);
	expect(scopedEntries(rows, "p2", "")).toEqual([]);
});

test("arrows wrap and Home and End jump", () => {
	expect(moveIndex("ArrowDown", 2, 3)).toBe(0);
	expect(moveIndex("ArrowUp", 0, 3)).toBe(2);
	expect(moveIndex("Home", 2, 3)).toBe(0);
	expect(moveIndex("End", 0, 3)).toBe(2);
	expect(moveIndex("a", 0, 3)).toBeNull();
	expect(moveIndex("End", 0, 0)).toBeNull();
});

test("a group caps at eight and expands on request", () => {
	const many = Array.from({ length: 11 }, (_, i) =>
		entry(`t${i}`, "Tasks", `Task ${i}`),
	);
	const capped = arrangeEntries(many, "task");
	expect(capped.shown).toHaveLength(8);
	expect(capped.hidden.Tasks).toBe(3);
	expect(arrangeEntries(many, "task", new Set(["Tasks"])).shown).toHaveLength(
		11,
	);
});
