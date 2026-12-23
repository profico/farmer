// Which better-auth endpoints are served, and what the served ones accept.
// The hooks that call these are in `./index.ts`.

import { APIError } from "better-auth/api";
import { and, eq, lt } from "drizzle-orm";
import { z } from "zod";

import { db } from "../db";
import { deviceCode, member, session } from "../db/schema/auth";
import { isDatabaseErrorText, loggableError } from "../lib/loggable-error";
import { updateOrganizationSettingsInput } from "../schema/organization";
import { INTEGRATION_PROVIDERS } from "./audit-hooks";

/**
 * Endpoints that no client of this app calls over HTTP. better-auth answers 404
 * for them. `auth.api.*` calls on the server do not pass this list, so a
 * service that needs one of them still works.
 */
export const DISABLED_PATHS = [
	"/get-access-token",
	"/refresh-token",
	"/account-info",
	"/update-user",
	"/update-session",
	"/list-sessions",
	"/revoke-session",
	"/organization/check-slug",
	"/organization/has-permission",
	"/organization/update",
	"/organization/delete",
	"/organization/get-full-organization",
	"/organization/set-active",
	"/organization/list",
	"/organization/remove-member",
	"/organization/update-member-role",
	"/organization/get-active-member",
	"/organization/get-active-member-role",
	"/organization/leave",
	"/organization/list-members",
	"/organization/invite-member",
	"/organization/reject-invitation",
	"/organization/cancel-invitation",
	"/organization/get-invitation",
	"/organization/list-invitations",
	"/organization/list-user-invitations",
	// The admin plugin serves impersonation only.
	"/admin/set-role",
	"/admin/get-user",
	"/admin/create-user",
	"/admin/update-user",
	"/admin/list-users",
	"/admin/list-user-sessions",
	"/admin/unban-user",
	"/admin/ban-user",
	"/admin/revoke-user-session",
	"/admin/revoke-user-sessions",
	"/admin/remove-user",
	"/admin/set-user-password",
	"/admin/has-permission",
];

/** The header the auth route writes the client address into, by the rule of
 *  `lib/client-address.ts`. The route replaces any copy from the caller. */
export const AUTH_CLIENT_IP_HEADER = "x-farmer-client-ip";

/** Endpoints that give a lasting credential or change how a person signs in. */
export const OWN_SESSION_PATHS = new Set([
	"/device/approve",
	"/oauth2/consent",
	"/link-social",
	"/oauth2/link",
	"/unlink-account",
]);

export const ownSessionRequired = () =>
	new APIError("FORBIDDEN", {
		code: "IMPERSONATING",
		message: "Not available while you impersonate someone.",
	});

export const integrationSignInRefused = () =>
	new APIError("FORBIDDEN", {
		code: "SIGN_IN_PROVIDER_CLOSED",
		message: "This connection cannot be used to sign in.",
	});

const badRequest = (message: string) =>
	new APIError("BAD_REQUEST", { message });

const signInStart = z.object({
	provider: z.string().optional(),
	providerId: z.string().optional(),
});

/** A client registration is stored, so it has a size limit. */
export const MAX_CLIENT_REGISTRATION = 8192;
/** The CLI and the app send no scope. */
export const MAX_DEVICE_SCOPE = 200;

const deviceRequest = z.object({
	scope: z.string().max(MAX_DEVICE_SCOPE).optional(),
	user_id: z.never().optional(),
});

type Body = Parameters<typeof signInStart.safeParse>[0];

const assertSignInProvider = (body: Body) => {
	const parsed = signInStart.safeParse(body).data;
	const provider = parsed?.provider ?? parsed?.providerId;
	if (provider && INTEGRATION_PROVIDERS.has(provider)) {
		throw integrationSignInRefused();
	}
};

const assertUnlinkable = (body: Body) => {
	const provider = signInStart.safeParse(body).data?.providerId;
	// Sign-in methods are removed by `accountService`, which records them.
	if (provider && !INTEGRATION_PROVIDERS.has(provider)) {
		throw badRequest("This sign-in method cannot be removed here.");
	}
};

const assertDeviceRequest = async (body: Body) => {
	if (!deviceRequest.safeParse(body).success) {
		throw badRequest("The device request is not valid.");
	}
	// The plugin removes an expired code only when somebody polls with it.
	await db.delete(deviceCode).where(lt(deviceCode.expiresAt, new Date()));
};

/** A picture comes from a sign-in provider, never from the sign-up form. */
const signUpRequest = z.object({ image: z.never().optional() });

/** The checks of a request body, by endpoint. */
export const assertRequestBody = async (path: string, body: Body) => {
	if (path === "/sign-up/email" && !signUpRequest.safeParse(body).success) {
		throw badRequest("A picture cannot be set here.");
	}
	if (path === "/sign-in/social" || path === "/sign-in/oauth2") {
		assertSignInProvider(body);
	}
	if (path === "/unlink-account") assertUnlinkable(body);
	if (path === "/device/code") await assertDeviceRequest(body);
	if (
		path === "/mcp/register" &&
		(JSON.stringify(body)?.length ?? 0) > MAX_CLIENT_REGISTRATION
	) {
		throw badRequest("The client registration is too large.");
	}
};

const MCP_SCOPES = new Set(["openid", "profile", "email", "offline_access"]);

const authorizeQuery = z.object({
	scope: z.string().optional(),
	code_challenge: z.string().optional(),
	code_challenge_method: z.string().optional(),
});

/**
 * Whether the authorize query passes the checks that the plugin answers with a
 * redirect to the client, before the person sees the consent screen.
 */
export const isAuthorizeQueryValid = (
	query: Parameters<typeof authorizeQuery.safeParse>[0],
): boolean => {
	const parsed = authorizeQuery.safeParse(query);
	if (!parsed.success) return false;
	const { scope, code_challenge, code_challenge_method } = parsed.data;
	const scopes = scope?.split(" ").filter(Boolean) ?? [];
	if (!scopes.every((name) => MCP_SCOPES.has(name))) return false;
	return code_challenge
		? code_challenge_method?.toLowerCase() === "s256"
		: !code_challenge_method;
};

/** The limits of the settings screen, for a workspace that the endpoint makes. */
export const assertOrganizationFields = (
	org: Parameters<typeof updateOrganizationSettingsInput.safeParse>[0] & {
		metadata?: object | string | null;
	},
) => {
	const parsed = updateOrganizationSettingsInput.safeParse(org);
	if (!parsed.success || org.metadata) {
		throw badRequest("The workspace details are not valid.");
	}
};

/** One of the roles of the app, never a list. */
export const assertSingleRole = (role: string) => {
	if (role !== "owner" && role !== "admin" && role !== "member") {
		throw badRequest("The invitation is not valid. Ask for a new one.");
	}
};

/** better-auth adds a row for each accept, also for somebody who has one. */
export const assertNotMember = async (
	userId: string,
	organizationId: string,
) => {
	const [held] = await db
		.select({ id: member.id })
		.from(member)
		.where(
			and(eq(member.userId, userId), eq(member.organizationId, organizationId)),
		)
		.limit(1);
	if (held) throw badRequest("You are already in this workspace.");
};

/** An impersonation session is a row of the impersonated person, so it has to
 *  be ended by the id of the person who started it. */
export const endImpersonationsBy = async (userId: string) => {
	await db.delete(session).where(eq(session.impersonatedBy, userId));
};

type LogArgument = Parameters<typeof loggableError>[0];

/** better-auth's own log lines, without the values of a database query. */
export const logAuthLine = (
	level: "debug" | "info" | "warn" | "error",
	message: string,
	...args: LogArgument[]
) => {
	const text = isDatabaseErrorText(undefined, message)
		? "Database error"
		: message;
	console[level](
		`[better-auth] ${text}`,
		...args.map((arg) => (arg instanceof Error ? loggableError(arg) : arg)),
	);
};
