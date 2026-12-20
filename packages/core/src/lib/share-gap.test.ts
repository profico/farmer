import { describe, expect, test } from "bun:test";

import { shareGapSeconds } from "./share-gap";

const line = (
	agreedSoFarSeconds: number | null,
	trackedSoFarSeconds: number,
) => ({
	agreedSoFarSeconds,
	trackedSoFarSeconds,
});

describe("shareGapSeconds", () => {
	test("a gap from a quarter hour up shows", () => {
		expect(shareGapSeconds(line(3600, 2700))).toBe(900);
	});

	test("a gap under a quarter hour does not", () => {
		expect(shareGapSeconds(line(3600, 2701))).toBeNull();
	});

	test("time over the agreed time is no gap", () => {
		expect(shareGapSeconds(line(3600, 7200))).toBeNull();
	});

	test("an unknown agreed time is no gap", () => {
		expect(shareGapSeconds(line(null, 0))).toBeNull();
	});
});
