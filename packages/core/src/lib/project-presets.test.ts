import { expect, test } from "bun:test";

import { projectTypeEnum } from "../schema/projects";
import { PROJECT_TYPE_PRESETS } from "./project-presets";

test("every project type has a preset", () => {
	for (const type of projectTypeEnum.options) {
		expect(PROJECT_TYPE_PRESETS[type]).toBeDefined();
	}
});

test("only a product team starts with a budget for each person", () => {
	const on = Object.entries(PROJECT_TYPE_PRESETS)
		.filter(([, preset]) => preset.budgetByPerson)
		.map(([type]) => type);
	expect(on).toEqual(["product_team"]);
});
