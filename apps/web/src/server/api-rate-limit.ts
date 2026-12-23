/**
 * Per-user and per-address ceilings on the token-authenticated surfaces (the
 * MCP server and the CLI's REST API), held in memory. Each surface has its own
 * buckets.
 *
 * A client may be a loop, not a person. There are two ceilings, reads and
 * writes: a flood of reads is load, but a flood of writes is a timesheet that
 * nobody can reconstruct. A legitimate session makes many reads.
 *
 * Buckets are separate per surface, so a client on one surface (Claude Code)
 * cannot use up the budget of a client on the other (a terminal). The numbers
 * can also differ per surface later.
 *
 * The state is per process. `startSchedulers` already assumes a single
 * instance (`docs/domains/deployment.md`). A deployment with more instances
 * needs a shared store here and a lock for the jobs.
 *
 * The window is fixed, not sliding. A burst across a boundary can reach twice
 * the limit, which is fine for a ceiling that only stops a runaway loop.
 */

import {
	clientAddress,
	trustedIpHeader,
} from "@farmer/core/lib/client-address";

/** The surfaces that keep their own buckets. */
export type RateLimitSurface = "mcp" | "cli";

export type Admission = { ok: true } | { ok: false; retryAfterSeconds: number };

const WINDOW_MS = 60_000;

/** Requests per user per minute. Generous: one `tools/list` plus a step's worth
 *  of calls is a handful, and so is `farmer week`, so this bites a loop and not
 *  a session. */
const MAX_REQUESTS = 300;

/** Writes per user per minute: an MCP tool call that is not `read`, or a CLI
 *  request with a method other than GET. */
const MAX_WRITES = 30;

/** Past this many tracked keys, drop the expired buckets on the way in. A map
 *  is keyed by user id or address and a bucket is never removed when its window
 *  ends, so without this a long-lived process keeps a row per caller who ever
 *  connected. */
const SWEEP_AT = 1_000;

type Bucket = { windowStartedAt: number; requests: number; writes: number };

const userBuckets = {
	mcp: new Map<string, Bucket>(),
	cli: new Map<string, Bucket>(),
} satisfies Record<RateLimitSurface, Map<string, Bucket>>;

const bucketFor = (
	surface: RateLimitSurface,
	userId: string,
	now: number,
): Bucket => {
	const buckets = userBuckets[surface];
	if (buckets.size >= SWEEP_AT) {
		for (const [key, bucket] of buckets) {
			if (now - bucket.windowStartedAt >= WINDOW_MS) buckets.delete(key);
		}
	}
	const existing = buckets.get(userId);
	if (existing && now - existing.windowStartedAt < WINDOW_MS) return existing;
	const fresh = { windowStartedAt: now, requests: 0, writes: 0 };
	buckets.set(userId, fresh);
	return fresh;
};

/** Seconds until this window rolls over — the `Retry-After` value. */
const retryAfter = (bucket: { windowStartedAt: number }, now: number) =>
	Math.max(1, Math.ceil((bucket.windowStartedAt + WINDOW_MS - now) / 1000));

/**
 * Count one HTTP request against the user, and say whether it may proceed.
 *
 * Returns the retry delay rather than a bare boolean, so the caller can answer
 * with a `Retry-After` a client can actually wait on instead of one it has to
 * guess.
 */
export const admitRequest = (
	surface: RateLimitSurface,
	userId: string,
): Admission => {
	const now = Date.now();
	const bucket = bucketFor(surface, userId, now);
	bucket.requests += 1;
	return bucket.requests > MAX_REQUESTS
		? { ok: false, retryAfterSeconds: retryAfter(bucket, now) }
		: { ok: true };
};

/**
 * Count one write against the user, and say whether it may run.
 *
 * Separate from `admitRequest` because a single MCP request may carry several
 * tool calls, and because the two ceilings are about different harms.
 */
export const admitWrite = (
	surface: RateLimitSurface,
	userId: string,
): Admission => {
	const now = Date.now();
	const bucket = bucketFor(surface, userId, now);
	bucket.writes += 1;
	return bucket.writes > MAX_WRITES
		? { ok: false, retryAfterSeconds: retryAfter(bucket, now) }
		: { ok: true };
};

// ── Per caller address, BEFORE the credential is resolved ────────────────────
//
// The per-user ceilings above need a user id, and a user id costs a session
// lookup or a token lookup — database reads. So they only ever limited people
// who had already authenticated: a caller with no credential, or a garbage
// one, cost queries on every request with nothing counting them. These two are
// keyed on the address the request came from and need no I/O at all.
//
// Two counters, because the two things they catch look different:
//  * a flood — any request at all, with a ceiling well above one user's 300 so
//    an office of agents behind one NAT address is not what it bites;
//  * guessing — requests whose credential resolved to nobody. Past a small
//    budget they get 429 instead of 401. A request with a valid credential is
//    served, because many people can share one address.
//
// The address comes from the one header `TRUSTED_IP_HEADER` names, or from the
// socket (`callerAddress` below). A deployment whose proxy does not overwrite
// that header lets a caller choose its own key; that weakens this to a
// per-claimed-address limit, and the hard cap on the map below is what keeps it
// from also becoming a memory leak.

/** Requests per caller address per minute, authenticated or not. */
const MAX_REQUESTS_PER_ADDRESS = 1_200;

/** Requests per caller address per minute whose credential resolved to no one. */
const MAX_AUTH_FAILURES_PER_ADDRESS = 30;

/** The most addresses tracked at once, per surface. Past it the oldest bucket
 *  is dropped, which at worst forgives one address early — the alternative is
 *  a map an attacker grows by varying a header. */
const MAX_TRACKED_ADDRESSES = 10_000;

type AddressBucket = {
	windowStartedAt: number;
	requests: number;
	authFailures: number;
};

const addressBuckets = {
	mcp: new Map<string, AddressBucket>(),
	cli: new Map<string, AddressBucket>(),
} satisfies Record<RateLimitSurface, Map<string, AddressBucket>>;

const addressBucketFor = (
	surface: RateLimitSurface,
	address: string,
	now: number,
): AddressBucket => {
	const buckets = addressBuckets[surface];
	const existing = buckets.get(address);
	if (existing && now - existing.windowStartedAt < WINDOW_MS) return existing;
	if (buckets.size >= SWEEP_AT) {
		for (const [key, bucket] of buckets) {
			if (now - bucket.windowStartedAt >= WINDOW_MS) buckets.delete(key);
		}
	}
	// Map iteration is insertion order, so the first key is the oldest window.
	while (buckets.size >= MAX_TRACKED_ADDRESSES) {
		const oldest = buckets.keys().next();
		if (oldest.done) break;
		buckets.delete(oldest.value);
	}
	const fresh = { windowStartedAt: now, requests: 0, authFailures: 0 };
	// Delete first so a renewed window moves to the back of the eviction order.
	buckets.delete(address);
	buckets.set(address, fresh);
	return fresh;
};

/** The address a request came from: the one header `TRUSTED_IP_HEADER` names
 *  (default `none`), else the socket address the production host
 *  recorded, else `"unknown"`, one shared bucket. See `lib/client-address.ts`.
 *  The variable is read per call, because this module also ships to the
 *  browser, where `process.env` is not there to read at import. */
export const callerAddress = (request: Request): string =>
	clientAddress(
		request.headers,
		trustedIpHeader(process.env.TRUSTED_IP_HEADER),
	);

/**
 * Count one request against its address, before anything is resolved, and say
 * whether it may proceed. Refuses once the address has spent its budget.
 */
export const admitCaller = (
	surface: RateLimitSurface,
	address: string,
): Admission => {
	const now = Date.now();
	const bucket = addressBucketFor(surface, address, now);
	bucket.requests += 1;
	return bucket.requests > MAX_REQUESTS_PER_ADDRESS
		? { ok: false, retryAfterSeconds: retryAfter(bucket, now) }
		: { ok: true };
};

/** Record that a request from this address presented no usable credential, and
 *  say whether it still gets the 401 rather than a 429. */
export const recordAuthFailure = (
	surface: RateLimitSurface,
	address: string,
): Admission => {
	const now = Date.now();
	const bucket = addressBucketFor(surface, address, now);
	bucket.authFailures += 1;
	return bucket.authFailures > MAX_AUTH_FAILURES_PER_ADDRESS
		? { ok: false, retryAfterSeconds: retryAfter(bucket, now) }
		: { ok: true };
};

/** Drop every counter on every surface. Tests only — nothing in the app resets
 *  a window. */
export const resetRateLimits = () => {
	for (const surface of ["mcp", "cli"] as const) {
		userBuckets[surface].clear();
		addressBuckets[surface].clear();
	}
};
