import { describe, expect, test } from "bun:test";

import { beginAttempt, endAttempts, isCurrentAttempt } from "./attempt";

describe("a sign-in attempt", () => {
	test("stays current until something ends it", () => {
		const screen = { current: 0 };
		const mine = beginAttempt(screen);
		expect(isCurrentAttempt(screen, mine)).toBe(true);
		screen.current = 0;
		expect(isCurrentAttempt(screen, mine)).toBe(false);
	});

	test("ends when another screen opens or starts one", () => {
		const older = { current: 0 };
		const first = beginAttempt(older);
		endAttempts();
		expect(isCurrentAttempt(older, first)).toBe(false);

		const second = beginAttempt(older);
		beginAttempt({ current: 0 });
		expect(isCurrentAttempt(older, second)).toBe(false);
	});
});
