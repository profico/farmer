import { describe, expect, test } from "bun:test";

import { applyDayAssemblyInput } from "./day-assembly";
import { upsertWorkingHoursDayInput } from "./working-hours";

const ID = "3f0c6a52-9c1d-4a6e-8a2f-1d2b7c9e4a10";

describe("applyDayAssemblyInput", () => {
	test("counts pull requests over all entries", () => {
		const entry = {
			taskId: ID,
			pullRequests: Array.from({ length: 50 }, (_, i) => ({
				projectGithubRepoId: ID,
				number: i + 1,
			})),
		};
		const parse = (entries: number) =>
			applyDayAssemblyInput.safeParse({
				date: "2026-09-01",
				entries: Array.from({ length: entries }, () => entry),
			}).success;
		expect(parse(2)).toBe(true);
		expect(parse(3)).toBe(false);
	});
});

describe("upsertWorkingHoursDayInput", () => {
	test("takes only a time of day", () => {
		const parse = (endTime: string) =>
			upsertWorkingHoursDayInput.safeParse({
				dayOfWeek: 1,
				enabled: true,
				startTime: "00:00",
				endTime,
			}).success;
		expect(parse("23:59")).toBe(true);
		expect(parse("24:00")).toBe(false);
		expect(parse("99:99")).toBe(false);
	});
});
