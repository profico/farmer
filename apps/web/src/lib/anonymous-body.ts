/**
 * The body limit for a caller with no session.
 *
 * The large limit of the host is for signed-in work (the Harvest import), so a
 * larger body needs a session. A route under `/api/` keeps the host's limit, for
 * the GitHub webhook, which has no cookie. `/api/auth/` and a path with a `%`
 * are not exempt.
 */

import { declaresBodyOver, readBodyUpTo } from "./request-body.ts";

export const MAX_ANONYMOUS_BODY_BYTES = 1024 * 1024;

const declaresSmallBody = (request: Request): boolean =>
	request.headers.has("content-length") &&
	!request.headers.has("transfer-encoding") &&
	!declaresBodyOver(request, MAX_ANONYMOUS_BODY_BYTES);

const isApiPath = (pathname: string): boolean =>
	pathname.startsWith("/api/") &&
	!pathname.startsWith("/api/auth/") &&
	!pathname.includes("%");

/** The request to hand on, or null when its body is over the limit and it has
 *  no session. A body of unknown length is read here to measure it. */
export const boundAnonymousBody = async (
	request: Request,
	hasSession: (headers: Headers) => Promise<boolean>,
): Promise<Request | null> => {
	if (
		!request.body ||
		isApiPath(new URL(request.url).pathname) ||
		declaresSmallBody(request) ||
		(await hasSession(request.headers))
	) {
		return request;
	}
	if (declaresBodyOver(request, MAX_ANONYMOUS_BODY_BYTES)) return null;
	const body = await readBodyUpTo(request, MAX_ANONYMOUS_BODY_BYTES);
	if (!body.ok) return null;
	return new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: body.bytes,
		signal: request.signal,
	});
};
