import { describe, expect, test } from "bun:test";

import {
	boundAnonymousBody,
	MAX_ANONYMOUS_BODY_BYTES,
} from "./anonymous-body.ts";

const OVER = MAX_ANONYMOUS_BODY_BYTES + 1;

const post = (size: number, { path = "/_serverFn/x", declared = true } = {}) =>
	new Request(`https://farmer.example${path}`, {
		method: "POST",
		headers: declared ? { "content-length": String(size) } : {},
		body: new Uint8Array(size),
	});

const signedOut = () => Promise.resolve(false);
const signedIn = () => Promise.resolve(true);

describe("boundAnonymousBody", () => {
	test("refuses a large body with no session, with or without a length", async () => {
		for (const declared of [true, false]) {
			const request = post(OVER, { declared });
			expect(await boundAnonymousBody(request, signedOut)).toBeNull();
		}
	});

	test("covers the sign-in routes", async () => {
		const request = post(OVER, { path: "/api/auth/sign-in/email" });
		expect(await boundAnonymousBody(request, signedOut)).toBeNull();
	});

	test("covers an API path that needs decoding", async () => {
		const request = post(OVER, { path: "/api/x%20/_serverFn/y" });
		expect(await boundAnonymousBody(request, signedOut)).toBeNull();
	});

	test("hands on a small body of unknown length in full", async () => {
		const bounded = await boundAnonymousBody(
			post(10, { declared: false }),
			signedOut,
		);
		expect((await bounded?.arrayBuffer())?.byteLength).toBe(10);
	});

	test("leaves a signed-in body and an API route alone", async () => {
		const signed = post(OVER);
		expect(await boundAnonymousBody(signed, signedIn)).toBe(signed);
		const hook = post(OVER, { path: "/api/github/webhook" });
		expect(await boundAnonymousBody(hook, signedOut)).toBe(hook);
	});
});
