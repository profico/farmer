import { expect, test } from "bun:test";

import { arrangeEntries, type CommandEntry } from "./command-bar.ts";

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

test("an empty query shows the pages, then a few projects", () => {
	expect(arrangeEntries(entries, "  ").map((e) => e.id)).toEqual([
		"g1",
		"p1",
		"p2",
	]);
});

test("a query matches name, code and client in group order", () => {
	expect(arrangeEntries(entries, "client one").map((e) => e.id)).toEqual([
		"p1",
		"c1",
	]);
	expect(arrangeEntries(entries, "ap").map((e) => e.id)).toEqual(["p2"]);
});
