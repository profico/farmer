import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { notAWorkspaceForTests, orgSlugFromPath } from "./org-path.ts";

describe("orgSlugFromPath", () => {
	test("reads the workspace of a page", () => {
		expect(orgSlugFromPath("/acme/settings/ai")).toBe("acme");
		expect(orgSlugFromPath("/acme")).toBe("acme");
	});

	test("answers null outside a workspace", () => {
		expect(orgSlugFromPath("/")).toBeNull();
		expect(orgSlugFromPath("/login")).toBeNull();
		expect(orgSlugFromPath("/api/assistant/stream")).toBeNull();
		expect(orgSlugFromPath("/%E0%A4%A/time")).toBeNull();
	});

	// A new top-level route that is not in the list would read as a workspace
	// slug, and every server function called from it would ask for that org.
	test("knows every top-level route that is not a workspace", () => {
		const routes = join(import.meta.dir, "..", "routes");
		const topLevel = readdirSync(routes)
			.filter((name) => !["__root.tsx", "index.tsx", "$orgSlug"].includes(name))
			.map((name) => name.replace(/\.tsx?$/, "").replace("[.]", "."));
		for (const name of topLevel) {
			expect(notAWorkspaceForTests.has(name)).toBe(true);
		}
	});
});
