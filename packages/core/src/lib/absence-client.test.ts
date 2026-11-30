import { afterEach, describe, expect, test } from "bun:test";

import {
	AbsenceIoError,
	absenceClient,
	hawkAuthorization,
} from "./absence-client";

const credentials = { keyId: "key-1", key: "secret-key" };

describe("hawkAuthorization", () => {
	test("signs a fixed request with the documented header", () => {
		// The hash and the mac were made with `openssl`, not with this module.
		const header = hawkAuthorization({
			credentials,
			url: "https://app.absence.io/api/v2/reasons",
			body: '{"skip":0}',
			ts: 1_700_000_000,
			nonce: "abc123",
		});
		expect(header).toBe(
			'Hawk id="key-1", ts="1700000000", nonce="abc123", hash="rkKIzgeOKNRKl++ybCVw9Z23TDmpDTM03qK0WX7dsx0=", mac="6NLwfSobx3lQyK8rp3W+wkt89FYy7O5G9yv9LT4qPVM="',
		);
	});
});

type Body = { totalCount?: number; data?: object[] };
const reply = (body: Body, status = 200) =>
	new Response(JSON.stringify(body), { status });

const reason = (n: number) => ({ _id: `r${n}`, name: `Reason ${n}` });

describe("absenceClient paging", () => {
	const realFetch = globalThis.fetch;
	let calls = 0;
	// A stand-in for `fetch` that counts its calls.
	const stubFetch = (answer: (init?: RequestInit) => Response) => {
		calls = 0;
		globalThis.fetch = Object.assign(
			async (_url: string | URL | Request, init?: RequestInit) => {
				calls += 1;
				return answer(init);
			},
			{ preconnect: realFetch.preconnect },
		);
	};
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	test("reads every page until totalCount", async () => {
		const all = Array.from({ length: 150 }, (_, n) => reason(n));
		stubFetch((init) => {
			const { skip, limit } = JSON.parse(String(init?.body));
			return reply({ totalCount: 150, data: all.slice(skip, skip + limit) });
		});
		const rows = await absenceClient.listReasons(credentials);
		expect(rows).toHaveLength(150);
		expect(calls).toBe(2);
	});

	test("a page that ends before totalCount throws", async () => {
		stubFetch(() => reply({ totalCount: 5, data: [reason(1)] }));
		await expect(absenceClient.listReasons(credentials)).rejects.toMatchObject({
			kind: "incomplete",
		});
	});

	test("a row repeated across pages is not enough to reach totalCount", async () => {
		const dup = Array.from({ length: 100 }, (_, n) => reason(n % 99));
		stubFetch(() => reply({ totalCount: 100, data: dup }));
		await expect(absenceClient.listReasons(credentials)).rejects.toMatchObject({
			kind: "incomplete",
		});
	});

	test("a row repeated across pages counts once", async () => {
		// Page two starts one row early, as when a row was added during the read.
		const all = Array.from({ length: 150 }, (_, n) => reason(n));
		stubFetch((init) => {
			const { skip, limit } = JSON.parse(String(init?.body));
			const from = skip === 0 ? 0 : skip - 1;
			return reply({ totalCount: 150, data: all.slice(from, from + limit) });
		});
		expect(await absenceClient.listReasons(credentials)).toHaveLength(150);
	});

	test("an HTTP error, an auth error and a bad body all throw", async () => {
		const cases: [Response, string][] = [
			[reply({}, 500), "http"],
			[reply({}, 401), "auth"],
			[reply({ totalCount: 1, data: [{ nope: true }] }), "parse"],
			[new Response("not json"), "parse"],
		];
		for (const [response, kind] of cases) {
			stubFetch(() => response.clone());
			const error = await absenceClient
				.listReasons(credentials)
				.catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(AbsenceIoError);
			expect(error).toMatchObject({ kind });
		}
	});
});
