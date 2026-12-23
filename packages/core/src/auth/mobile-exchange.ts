import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import type { AuthContext, BetterAuthPlugin } from "better-auth";
import {
	APIError,
	createAuthEndpoint,
	createAuthMiddleware,
} from "better-auth/api";
import { and, eq, gt, like, lt } from "drizzle-orm";
import { z } from "zod";

import { db } from "../db";
import { session, verification } from "../db/schema/auth";

/**
 * The exchange code of the mobile sign-in (ADR 0005).
 *
 * The browser leg of a provider sign-in ends in a `farmer://` link. Another
 * app on the phone can claim the same scheme, so the link must not carry the
 * session. It carries a one-time code. The code is useless without the
 * verifier, a secret that only the app that started the flow holds.
 *
 * The flow, as PKCE (RFC 7636) with the method S256:
 *
 *  1. The app makes a random verifier and sends only its challenge (the
 *     base64url SHA-256) as the `cc` parameter of the `callbackURL` that it
 *     gives to the sign-in start.
 *  2. The provider callback redirects to that `callbackURL`. `cc` survives the
 *     round trip, because the OAuth state keeps the URL as the app gave it.
 *     The `expo()` plugin adds `cookie=<Set-Cookie>`. The hook below runs
 *     after the plugin and removes the cookie and `cc`.
 *  3. The hook stores a pending confirmation and sends the browser to the
 *     confirmation page (`mobile-confirm.ts`). When the person continues
 *     there, the server makes `code=<random>` and redirects to the app.
 *  4. The app sends the code and the verifier to `POST /mobile/exchange`. The
 *     answer is the session token.
 *
 * The code is 32 random bytes. The server keeps only its SHA-256, in the
 * `verification` table of better-auth, with the challenge and the session id.
 * A code lives for `EXCHANGE_TTL_MS` and works once: an attempt deletes the
 * row, whether the verifier is right or not. A hostile app that holds a code
 * can stop a sign-in but cannot make a session.
 *
 * The exchange is the only path. A callback link never carries the session:
 * with no valid `cc` it carries `error=exchange_failed`.
 */

/** How long a code lives. The app redeems it as soon as the link opens. */
export const EXCHANGE_TTL_MS = 60_000;

export const EXCHANGE_PATH = "/mobile/exchange";

/** The confirmation page of `mobile-confirm.ts`, under the auth base path. */
export const CONFIRM_PATH = "/mobile/confirm";

const IDENTIFIER_PREFIX = "mobile-exchange:";

/** A base64url SHA-256 is 43 characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

const sha256 = (value: string) => createHash("sha256").update(value).digest();

const identifierFor = (code: string) =>
	`${IDENTIFIER_PREFIX}${sha256(code).toString("hex")}`;

/** The S256 challenge of a verifier. */
export const challengeFor = (verifier: string) =>
	sha256(verifier).toString("base64url");

const storedValue = z.object({ challenge: z.string(), sessionId: z.string() });

/**
 * Stores a new code for a session and returns it. The caller puts it in the
 * link. Rows that expired are removed here, so the table does not grow.
 */
export const mintExchangeCode = async (
	sessionId: string,
	challenge: string,
	now: Date = new Date(),
): Promise<string> => {
	await db
		.delete(verification)
		.where(
			and(
				like(verification.identifier, `${IDENTIFIER_PREFIX}%`),
				lt(verification.expiresAt, now),
			),
		);
	const code = randomBytes(32).toString("base64url");
	await db.insert(verification).values({
		id: randomBytes(16).toString("hex"),
		identifier: identifierFor(code),
		value: JSON.stringify({ challenge, sessionId }),
		expiresAt: new Date(now.getTime() + EXCHANGE_TTL_MS),
	});
	return code;
};

/**
 * Turns a code and its verifier into the session token. Returns null for
 * every failure, so the caller cannot say which one it was: an unknown code,
 * a used one, an expired one, a wrong verifier, a session that ended.
 *
 * The delete is the single use. It removes the row and returns it in one
 * statement, so two requests with the same code cannot both get the row.
 */
export const redeemExchangeCode = async (
	code: string,
	verifier: string,
	now: Date = new Date(),
): Promise<string | null> => {
	const [row] = await db
		.delete(verification)
		.where(
			and(
				eq(verification.identifier, identifierFor(code)),
				gt(verification.expiresAt, now),
			),
		)
		.returning({ value: verification.value });
	if (!row) return null;
	let stored: z.infer<typeof storedValue>;
	try {
		stored = storedValue.parse(JSON.parse(row.value));
	} catch {
		return null;
	}
	const expected = Buffer.from(stored.challenge);
	const given = Buffer.from(challengeFor(verifier));
	if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
		return null;
	}
	const [live] = await db
		.select({ token: session.token })
		.from(session)
		.where(and(eq(session.id, stored.sessionId), gt(session.expiresAt, now)));
	return live?.token ?? null;
};

const refused = () =>
	new APIError("BAD_REQUEST", {
		message: "The code is not valid.",
		code: "INVALID_EXCHANGE",
	});

const exchangeBody = z.object({
	code: z.string().min(1).max(128),
	verifier: z.string().min(43).max(128),
});

/** How long the confirmation page waits for the person. */
export const CONFIRMATION_TTL_MS = 5 * 60_000;

/** The signed cookie that names the session which the confirmation page asks
 *  about. It signs nobody in. */
export const confirmCookie = (context: {
	createAuthCookie: AuthContext["createAuthCookie"];
}) =>
	context.createAuthCookie("mobile_confirm", {
		maxAge: CONFIRMATION_TTL_MS / 1000,
	});

/** Takes the new session's cookies out of the response. Expiring them would
 *  also sign out the web session that the browser already holds. */
const dropSessionCookies = (
	authCookies: AuthContext["authCookies"],
	responseHeaders: Headers | undefined,
) => {
	if (!responseHeaders) return;
	const names = [
		authCookies.sessionToken.name,
		authCookies.sessionData.name,
		authCookies.dontRememberToken.name,
	];
	const kept = responseHeaders
		.getSetCookie()
		.filter((line) => !names.some((name) => line.startsWith(`${name}=`)));
	responseHeaders.delete("set-cookie");
	for (const line of kept) responseHeaders.append("set-cookie", line);
};

const CONFIRMATION_PREFIX = "mobile-confirm:";

const confirmationIdentifier = (id: string) =>
	`${CONFIRMATION_PREFIX}${sha256(id).toString("hex")}`;

const pendingValue = z.object({
	challenge: z.string(),
	sessionId: z.string(),
	link: z.string(),
});

export type PendingConfirmation = z.infer<typeof pendingValue>;

/**
 * Stores a sign-in that waits for the person to confirm it, and returns the
 * one-time id of the confirmation page. `link` is the `farmer://` link with
 * no code. The server keeps only the hash of the id. Rows that expired are
 * removed here, so the table does not grow.
 */
export const startConfirmation = async (
	pending: PendingConfirmation,
	now: Date = new Date(),
): Promise<string> => {
	await db
		.delete(verification)
		.where(
			and(
				like(verification.identifier, `${CONFIRMATION_PREFIX}%`),
				lt(verification.expiresAt, now),
			),
		);
	const id = randomBytes(32).toString("base64url");
	await db.insert(verification).values({
		id: randomBytes(16).toString("hex"),
		identifier: confirmationIdentifier(id),
		value: JSON.stringify(pending),
		expiresAt: new Date(now.getTime() + CONFIRMATION_TTL_MS),
	});
	return id;
};

const parsePending = (value: string): PendingConfirmation | null => {
	try {
		return pendingValue.parse(JSON.parse(value));
	} catch {
		return null;
	}
};

/** Reads a live confirmation and leaves it in place, for the page. */
export const peekConfirmation = async (
	id: string,
	now: Date = new Date(),
): Promise<PendingConfirmation | null> => {
	const [row] = await db
		.select({ value: verification.value })
		.from(verification)
		.where(
			and(
				eq(verification.identifier, confirmationIdentifier(id)),
				gt(verification.expiresAt, now),
			),
		);
	return row ? parsePending(row.value) : null;
};

/**
 * Spends a confirmation and returns it, or null for an unknown, used or
 * expired id. The delete is the single use: two requests with the same id
 * cannot both get the row.
 */
export const takeConfirmation = async (
	id: string,
	now: Date = new Date(),
): Promise<PendingConfirmation | null> => {
	const [row] = await db
		.delete(verification)
		.where(
			and(
				eq(verification.identifier, confirmationIdentifier(id)),
				gt(verification.expiresAt, now),
			),
		)
		.returning({ value: verification.value });
	return row ? parsePending(row.value) : null;
};

/**
 * Rewrites the redirect of a callback that ends at the app (a link that is
 * not http or https). The session cookie that `expo()` added never stays in
 * the link. A valid `cc` and a new session give the address of the
 * confirmation page (`confirmPage?id=<one-time id>`), not a code: the code
 * comes only after the person confirms there. A callback that has an `error`
 * already (a refused sign-in) keeps that error and goes to the app, because
 * the callback still sets a cookie (the one that clears the state cookie).
 * Any other callback gives `error=exchange_failed`: a `cc` that is not a
 * challenge, no `cc`, or no new session.
 */
export const rewriteExchangeRedirect = async (
	location: string,
	newSessionId: string | null,
	confirmPage: string,
): Promise<string | null> => {
	let url: URL;
	try {
		url = new URL(location);
	} catch {
		return null;
	}
	if (url.protocol === "http:" || url.protocol === "https:") return null;
	const challenge = url.searchParams.get("cc");
	url.searchParams.delete("cookie");
	url.searchParams.delete("cc");
	// The app compares it with the server that it chose (RFC 9207).
	url.searchParams.set("iss", new URL(confirmPage).origin);
	if (url.searchParams.has("error")) return url.toString();
	if (!newSessionId || challenge === null || !CHALLENGE.test(challenge)) {
		url.searchParams.set("error", "exchange_failed");
		return url.toString();
	}
	const id = await startConfirmation({
		challenge,
		sessionId: newSessionId,
		link: url.toString(),
	});
	return `${confirmPage}?${new URLSearchParams({ id })}`;
};

/**
 * The plugin. It must come after `expo()` in the plugin list: the hooks of
 * plugins run in the order of the list, and this one reads what `expo()`
 * wrote.
 */
export const mobileExchange = () =>
	({
		id: "mobile-exchange",
		hooks: {
			after: [
				{
					// The same paths as the hook of `expo()`, so every redirect that
					// `expo()` can add a cookie to passes here.
					matcher: (context) =>
						!!(
							context.path?.startsWith("/callback") ||
							context.path?.startsWith("/oauth2/callback") ||
							context.path?.startsWith("/magic-link/verify") ||
							context.path?.startsWith("/verify-email")
						),
					handler: createAuthMiddleware(async (ctx) => {
						const location = ctx.context.responseHeaders?.get("location");
						if (!location) return;
						// `expo()` adds the cookie only to a trusted origin.
						if (!ctx.context.isTrustedOrigin(location)) return;
						const confirmPage = `${ctx.context.baseURL}${CONFIRM_PATH}`;
						const rewritten = await rewriteExchangeRedirect(
							location,
							ctx.context.newSession?.session.id ?? null,
							confirmPage,
						);
						if (!rewritten) return;
						ctx.setHeader("location", rewritten);
						const created = ctx.context.newSession;
						if (!created) return;
						// The browser gets no web session from an app sign-in: only the
						// confirmation page can use this one. A web session that it
						// held before stays.
						const { authCookies, responseHeaders } = ctx.context;
						dropSessionCookies(authCookies, responseHeaders);
						if (!rewritten.startsWith(confirmPage)) {
							await ctx.context.internalAdapter.deleteSession(
								created.session.token,
							);
							return;
						}
						const cookie = confirmCookie(ctx.context);
						await ctx.setSignedCookie(
							cookie.name,
							created.session.id,
							ctx.context.secret,
							cookie.attributes,
						);
					}),
				},
			],
		},
		endpoints: {
			mobileExchange: createAuthEndpoint(
				EXCHANGE_PATH,
				{ method: "POST", body: exchangeBody },
				async (ctx) => {
					const token = await redeemExchangeCode(
						ctx.body.code,
						ctx.body.verifier,
					);
					if (!token) throw refused();
					return ctx.json({ token });
				},
			),
		},
		// An unauthenticated endpoint with a secret in the body. A code has 256
		// bits, so a guess cannot succeed; the limit keeps the table reads down.
		rateLimit: [
			{
				pathMatcher: (path) => path === EXCHANGE_PATH,
				window: 60,
				max: 20,
			},
		],
	}) satisfies BetterAuthPlugin;
