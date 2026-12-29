import type { CallToolRequest } from "@modelcontextprotocol/sdk/types.js";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { declaresBodyOver, readBodyUpTo } from "#/lib/request-body.ts";
import { resolveMcpOrgContext } from "#/server/api-auth.ts";
import {
	admitCaller,
	type Admission,
	admitRequest,
	admitWrite,
	callerAddress,
	recordAuthFailure,
} from "#/server/api-rate-limit.ts";

/**
 * The MCP server: the assistant's tool layer over Streamable HTTP. See
 * `docs/domains/mcp-server.md`.
 *
 * It is a server route, not a `createServerFn`, because it speaks a wire
 * protocol. It authenticates through `server/api-auth.ts`, not the middleware
 * in `server/auth.ts`.
 *
 * **The organization is in the URL.** An access token carries a `userId` and
 * scopes, not an active organization, and every service `Ctx` needs one. The
 * slug in the path keeps tenancy an explicit parameter.
 *
 * **The authorization is the caller's own `Ctx`.** Every tool runs a service
 * with it, and each service re-resolves `Access` and asserts. This file holds
 * no permission logic: `available` only decides what the client is told.
 *
 * **Stateless, one server per request.** A restart loses an MCP session, so
 * `sessionIdGenerator` is `undefined`. `enableJsonResponse` fits a plain JSON
 * body from a server-route handler.
 */

/** Every tool call's arguments, before the tool's own schema narrows them.
 *  The transport has already parsed the JSON, so unlike the assistant's own
 *  loop there is no "that wasn't JSON" case left to report — only "that wasn't
 *  an object". */
const argumentsPayload = z.record(z.string(), z.json());

/** A tool result. `isError` is written out even when false, rather than left
 *  off — the protocol's default, said out loud, so the two shapes this file
 *  returns are one shape with a flag rather than two objects to keep in step. */
const text = (body: string, isError = false) => ({
	content: [{ type: "text" as const, text: body }],
	isError,
});

/** The 401 that starts the OAuth flow.
 *
 *  `WWW-Authenticate` is the load-bearing part: it is the ONLY thing that tells
 *  a client where to discover the authorization server, so without it a fresh
 *  connection fails with no way to fix itself. `Access-Control-Expose-Headers`
 *  is what lets a browser-based client read it at all.
 *
 *  The origin is `BETTER_AUTH_URL`, NOT the request's own. It has to be the
 *  same one better-auth publishes, because the document this header points at
 *  names its own `resource` — and a client that is sent to one origin and reads
 *  another there is looking at metadata for a resource it did not ask about.
 *  Both discovery routes derive theirs from that variable, and so does
 *  `getPublicAppConfig().appOrigin`, so this is the third reader of one answer
 *  rather than a second answer. Falling back to the request origin keeps the
 *  header well-formed on a deployment that has not set it, which is already
 *  broken for the OAuth callbacks. */
const unauthorized = (requestOrigin: string) => {
	const origin =
		URL.parse(process.env.BETTER_AUTH_URL ?? "")?.origin ?? requestOrigin;
	const challenge = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
	return Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: "Unauthorized: Authentication required" },
			id: null,
		},
		{
			status: 401,
			headers: {
				"WWW-Authenticate": challenge,
				"Access-Control-Expose-Headers": "WWW-Authenticate",
			},
		},
	);
};

const tooManyRequests = (retryAfterSeconds: number) =>
	Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: "Too many requests" },
			id: null,
		},
		{ status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
	);

/** The largest MCP request body read. A tool call's arguments are a handful of
 *  ids, dates and a note. The widest one the schemas admit, `apply_day_assembly`
 *  with 50 entries at the 10,000-character note limit, is about half a
 *  megabyte, so 1MB refuses no legitimate call. The SDK's transport would
 *  otherwise `request.json()` whatever arrived, up to the host's global limit. */
const MAX_MCP_BODY_BYTES = 1024 * 1024;

const payloadTooLarge = () =>
	Response.json(
		{
			jsonrpc: "2.0",
			error: {
				code: -32000,
				message: `Request body too large (max ${MAX_MCP_BODY_BYTES} bytes)`,
			},
			id: null,
		},
		{ status: 413 },
	);

const serverFailed = () =>
	Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32603, message: "The server failed. Try again." },
			id: null,
		},
		{ status: 500 },
	);

/** The stateless server has no stream to open and no session to end. */
const methodNotAllowed = () =>
	Response.json(
		{
			jsonrpc: "2.0",
			error: { code: -32000, message: "Method not allowed" },
			id: null,
		},
		{ status: 405, headers: { Allow: "POST" } },
	);

/**
 * The tool calls of one request, which may carry a batch. They run one at a
 * time, and each past the first counts as a request of its own (the first is
 * the HTTP request, already counted).
 */
const toolCallQueue = (userId: string) => {
	let calls = 0;
	let last: Promise<unknown> = Promise.resolve();
	return <TResult>(run: () => Promise<TResult>) => {
		calls += 1;
		const admitted: Admission =
			calls > 1 ? admitRequest("mcp", userId) : { ok: true };
		if (!admitted.ok) {
			return text(
				`Too many requests. Wait ${admitted.retryAfterSeconds}s and try again.`,
				true,
			);
		}
		const next = last.then(run);
		last = next.catch(() => undefined);
		return next;
	};
};

/** The caller's Ctx, or the Response that refuses the request. */
const authenticate = async (request: Request, orgSlug: string) => {
	const address = callerAddress(request);
	let ctx: Awaited<ReturnType<typeof resolveMcpOrgContext>>;
	try {
		ctx = await resolveMcpOrgContext(request, orgSlug);
	} catch (error) {
		// Logged without the values of its query.
		const { loggableError } = await import("@farmer/core/lib/loggable-error");
		console.error("[mcp] sign-in failed", loggableError(error));
		return serverFailed();
	}
	if (ctx) return ctx;
	// A slug that does not exist, a caller with no credential and an ex-member
	// are one answer on purpose — see `resolveMcpOrgContext`.
	const failed = recordAuthFailure("mcp", address);
	return failed.ok
		? unauthorized(new URL(request.url).origin)
		: tooManyRequests(failed.retryAfterSeconds);
};

const handle = async (request: Request, orgSlug: string) => {
	// The kill switch, before auth and before anything is imported: a feature
	// switched off at the deployment has no live endpoint, rather than one that
	// authenticates a client and then refuses it. 404 rather than 403 for the
	// same reason as the assistant's stream — there is nothing here to be
	// authorized for. Deliberately NOT `isAssistantEnabled`: see lib/mcp-flag.ts.
	const { isMcpEnabled } = await import("@farmer/core/lib/mcp-flag");
	if (!isMcpEnabled()) {
		return Response.json({ error: "Not found" }, { status: 404 });
	}

	// Counted by address BEFORE the credential is resolved: resolving it is a
	// session read and a token read, and the per-user limit below cannot apply
	// to a caller that never became a user. See api-rate-limit.ts.
	const caller = admitCaller("mcp", callerAddress(request));
	if (!caller.ok) return tooManyRequests(caller.retryAfterSeconds);
	// The declared size, before the credential is resolved: it is a header read
	// and costs nothing. A body with no Content-Length is measured below.
	if (declaresBodyOver(request, MAX_MCP_BODY_BYTES)) return payloadTooLarge();

	const ctx = await authenticate(request, orgSlug);
	if (ctx instanceof Response) return ctx;

	const admitted = admitRequest("mcp", ctx.userId);
	if (!admitted.ok) return tooManyRequests(admitted.retryAfterSeconds);
	// After the credential, so a client with none still gets the 401 that starts
	// its OAuth flow.
	if (request.method !== "POST") return methodNotAllowed();

	const { ctxAccess, findTool, agentErrorMessage, mcpToolDefinitions } =
		await import("@farmer/core/services");
	// Already resolved and memoized at the boundary; this reads the memo.
	const access = await ctxAccess(ctx);

	const [{ Server }, { WebStandardStreamableHTTPServerTransport }, types] =
		await Promise.all([
			import("@modelcontextprotocol/sdk/server/index.js"),
			import("@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"),
			import("@modelcontextprotocol/sdk/types.js"),
		]);

	// Deferred with the SDK above and for the same reason: `routeTree.gen.ts`
	// imports every route module statically, so a top-level import of either
	// would ship to the browser. It is a no-op where PostHog is not configured.
	const { instrumentMcpAnalytics } = await import("#/lib/posthog-mcp.ts");

	const server = new Server(
		{ name: "farmer", version: "1.0.0" },
		{
			capabilities: { tools: {} },
			instructions: `Farmer is a time-tracking app for a software agency. Every tool acts as the signed-in person, in the one organization this connection names — ids are looked up with a read tool, never invented, and durations are whole quarter-hours.\n\nRepository defaults: a git repository may hold a \`.farmer.jsonc\` file (JSON with comments) with \`org\` (an organization slug), \`project\` (a project id) and optionally \`task\` (a task id). Look for it in the working directory and each parent up to the directory that contains \`.git\`; the nearest file wins and files are never merged; outside a git repository none applies. If its \`org\` is not "${orgSlug}", this connection's organization, stop and tell the person. Otherwise use \`project\` and \`task\` only as defaults for create_time_entry and create_time_entries, only for a value the person did not name, and tell the person which values came from which file. If the person asks you to create the file, write it at the git root (or in the package directory of a monorepo) with \`org\` set to "${orgSlug}", a project id from list_projects and, if they want one, a task id from list_tasks that is not an absence task, each id followed by a \`// <name>\` comment; ask before you replace a file that already exists.`,
		},
	);

	// Before the handlers, not after: `instrument` patches `setRequestHandler`,
	// so what it wraps is what is registered from here on.
	instrumentMcpAnalytics(server, ctx);

	server.setRequestHandler(types.ListToolsRequestSchema, () => ({
		tools: mcpToolDefinitions(access),
	}));

	const inTurn = toolCallQueue(ctx.userId);
	const callTool = async (call: CallToolRequest) => {
		const tool = findTool(call.params.name);
		// Four different answers, not one, and the wording is `executeTool`'s for
		// the same reason it is worded that way there: an unknown tool, a tool the
		// caller was not offered, bad arguments and a service that refused are
		// four different mistakes, and telling the model which one it made is the
		// difference between it correcting the call and repeating it.
		if (!tool) return text(`Unknown tool "${call.params.name}".`, true);
		// Not a security check — the service behind it would refuse anyway. But a
		// client caches a tool list, and a stored connection outlives the role its
		// owner held when it was made.
		if (tool.available && !tool.available(access)) {
			return text(`"${call.params.name}" is not available to this user.`, true);
		}

		const parsed = argumentsPayload.safeParse(call.params.arguments ?? {});
		if (!parsed.success) {
			return text("The arguments were not a JSON object.", true);
		}

		if (tool.kind !== "read") {
			const write = admitWrite("mcp", ctx.userId);
			if (!write.ok) {
				return text(
					`Too many writes. Wait ${write.retryAfterSeconds}s and try again.`,
					true,
				);
			}
		}

		try {
			// Uncapped, unlike the assistant's own `stringifyResult`. That cap
			// exists because the result re-enters OUR next prompt and we pay for it
			// on every step; here the client owns its context and its budget, and
			// silently truncating a JSON array into a string it might store is a
			// worse answer than a large one.
			return text(JSON.stringify((await tool.run(ctx, parsed.data)) ?? null));
		} catch (error) {
			// A refusal is information the client can act on ("you aren't assigned
			// to that project"), not a transport failure — so it comes back as a
			// tool result rather than a JSON-RPC error. Only a message written for
			// the person passes (`classifyServiceError`): a `DrizzleQueryError`
			// carries the SQL and its parameters, and that stays in the log.
			// `agentErrorMessage` adds how to recover from a refused task or project id.
			const message = error instanceof Error ? agentErrorMessage(error) : null;
			if (message === null) {
				const { loggableError } =
					await import("@farmer/core/lib/loggable-error");
				console.error(
					`[mcp] tool "${call.params.name}" failed`,
					loggableError(error),
				);
			}
			return text(
				`Error: ${message ?? "the tool failed on the server."}`,
				true,
			);
		}
	};
	server.setRequestHandler(types.CallToolRequestSchema, (call) =>
		inTurn(() => callTool(call)),
	);

	// Read with a ceiling before the transport sees it, because the transport
	// reads without one. The bytes go back into a fresh Request so the transport
	// still does its own parsing and its own errors. The signal goes along, so a
	// client that hangs up still aborts the call.
	const body = await readBodyUpTo(request, MAX_MCP_BODY_BYTES);
	if (!body.ok) return payloadTooLarge();
	const message = new Request(request.url, {
		method: request.method,
		headers: request.headers,
		body: body.bytes,
		signal: request.signal,
	});

	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	await server.connect(transport);
	return transport.handleRequest(message);
};

export const Route = createFileRoute("/api/mcp/$orgSlug")({
	server: {
		handlers: {
			// All three verbs the Streamable HTTP transport defines. GET and DELETE
			// have handlers so that the answer is the protocol's own 405 rather
			// than the router's 404, which a client reads as a wrong URL.
			GET: ({ request, params }) => handle(request, params.orgSlug),
			POST: ({ request, params }) => handle(request, params.orgSlug),
			DELETE: ({ request, params }) => handle(request, params.orgSlug),
		},
	},
});
