import { describe, expect, test } from "bun:test";

import { projectPageAccess } from "./project-access.ts";
import { groupProjects, projectRouteOf, tabFor } from "./project-panel.ts";

const project = (
	id: string,
	name: string,
	client: string,
	internal = false,
	status = "active",
) => ({
	id,
	name,
	code: null,
	status,
	client: { name: client, isInternal: internal },
});

describe("projectRouteOf", () => {
	test("reads the project and the tab", () => {
		expect(projectRouteOf("/acme/projects/p1", "acme")).toEqual({
			projectId: "p1",
			tab: "overview",
		});
		expect(projectRouteOf("/acme/projects/p1/team/", "acme")?.tab).toBe("team");
		expect(projectRouteOf("/acme/projects/p1/settings", "acme")?.tab).toBe(
			"settings",
		);
	});

	test("is null on the list and on other pages", () => {
		expect(projectRouteOf("/acme/projects", "acme")).toBeNull();
		expect(projectRouteOf("/acme/reports", "acme")).toBeNull();
		expect(projectRouteOf("/acme/projects/p1/other", "acme")).toBeNull();
	});
});

describe("groupProjects", () => {
	const all = [
		project("1", "Beta", "Client B"),
		project("2", "Alpha", "Client A"),
		project("3", "Home", "Internal", true),
		project("4", "Old", "Client A", false, "archived"),
	];

	const active = (p: (typeof all)[number]) => p.status === "active";

	test("groups by client, internal last, excluded out", () => {
		const groups = groupProjects(all, "", "Acme Ltd", active);
		expect(groups.map((g) => g.label)).toEqual([
			"Client A",
			"Client B",
			"Acme Ltd",
		]);
		expect(groups[0]?.rows.map((r) => r.id)).toEqual(["2"]);
	});

	test("filters by client name", () => {
		const groups = groupProjects(all, "client b", "Acme Ltd", active);
		expect(groups.map((g) => g.rows[0]?.id)).toEqual(["1"]);
	});
});

describe("tabFor", () => {
	const lead = projectPageAccess(false, "team_lead");
	test("falls back to overview where the tab is not allowed", () => {
		expect(tabFor("team", lead)).toBe("team");
		expect(tabFor("settings", lead)).toBe("overview");
		expect(tabFor("team", projectPageAccess(false, "member"))).toBe("overview");
		expect(tabFor("overview", lead)).toBe("overview");
	});
});
