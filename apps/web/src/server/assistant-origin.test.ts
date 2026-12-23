import { expect, test } from "bun:test";

import { isFromOwnPage } from "./assistant-origin.ts";

const post = (headers: Record<string, string>) =>
	new Request("https://farmer.example.com/api/assistant/stream", {
		method: "POST",
		headers,
	});

test("takes only JSON from this site's own page", () => {
	const json = { "content-type": "application/json" };
	expect(isFromOwnPage(post(json))).toBe(true);
	expect(
		isFromOwnPage(post({ ...json, "sec-fetch-site": "same-origin" })),
	).toBe(true);
	expect(isFromOwnPage(post({ ...json, "sec-fetch-site": "same-site" }))).toBe(
		false,
	);
	expect(isFromOwnPage(post({ "content-type": "text/plain" }))).toBe(false);
});
