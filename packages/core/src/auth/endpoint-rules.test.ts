// What better-auth serves over HTTP (`./endpoint-rules.ts`). Through
// `auth.handler`, so the hooks run where they run in production.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { db } from "../db";
import {
	invitation,
	member,
	organization,
	session,
	user,
} from "../db/schema/auth";
import { setInstanceSettingsForTests } from "../lib/instance-settings";
import {
	apiTokensService,
	MAX_API_TOKENS_PER_USER,
} from "../services/api-tokens.service";
import { at, createTestDb, type TestDb } from "../test/harness";
import { endImpersonationsBy, isAuthorizeQueryValid } from "./endpoint-rules";
import { auth } from "./index";

const ORIGIN = "http://localhost:3000";

let harness: TestDb;
let admin: { id: string; cookie: string };
let person: { id: string; cookie: string };
let impersonating: string;

const cookiesOf = (response: Response) =>
	response.headers
		.getSetCookie()
		.filter((cookie) => !/Max-Age=0/i.test(cookie))
		.map((cookie) => cookie.split(";")[0])
		.join("; ");

const signUp = async (email: string) => {
	const response = await auth.api.signUpEmail({
		body: { name: email, email, password: "correct horse battery" },
		asResponse: true,
	});
	const body = await response.json();
	return { id: String(body.user.id), cookie: cookiesOf(response) };
};

const call = (
	path: string,
	cookie: string,
	body?: Record<string, string | number | boolean | string[]>,
) =>
	auth.handler(
		new Request(`${ORIGIN}/api/auth${path}`, {
			method: body ? "POST" : "GET",
			headers: { "content-type": "application/json", origin: ORIGIN, cookie },
			body: body && JSON.stringify(body),
		}),
	);

const impersonatedRow = async () =>
	at(
		await db.select().from(session).where(eq(session.impersonatedBy, admin.id)),
		0,
	);

beforeAll(async () => {
	harness = await createTestDb();
	setInstanceSettingsForTests({ REGISTRATION_OPEN: "true" });
	admin = await signUp("admin@example.com");
	person = await signUp("person@example.com");
	const started = await call("/admin/impersonate-user", admin.cookie, {
		userId: person.id,
	});
	impersonating = cookiesOf(started);
});

afterAll(async () => {
	setInstanceSettingsForTests(undefined);
	await harness.close();
});

describe("endpoints no client calls", () => {
	test.each([
		"/list-sessions",
		"/organization/list-members",
		"/organization/get-full-organization",
		"/organization/list-invitations",
	])("%s is not served", async (path) => {
		expect((await call(path, person.cookie)).status).toBe(404);
	});

	test.each([
		"/get-access-token",
		"/update-user",
		"/organization/invite-member",
		"/organization/update",
		"/organization/leave",
		"/organization/has-permission",
		"/admin/list-user-sessions",
	])("%s is not served", async (path) => {
		expect((await call(path, admin.cookie, {})).status).toBe(404);
	});
});

describe("an impersonation session", () => {
	test.each(["/device/approve", "/oauth2/consent", "/link-social"])(
		"cannot call %s",
		async (path) => {
			const response = await call(path, impersonating, {});
			expect(response.status).toBe(403);
			expect(await response.json()).toMatchObject({ code: "IMPERSONATING" });
		},
	);

	test("cannot make an API token", async () => {
		await expect(
			apiTokensService.create(
				{
					organizationId: "org",
					userId: person.id,
					actor: { via: "web", impersonatorId: admin.id },
				},
				{ name: "t", scope: "write", workspace: "all", expiresInDays: null },
			),
		).rejects.toThrow(/impersonate/);
	});

	test("keeps its end when better-auth refreshes sessions", async () => {
		const before = await impersonatedRow();
		// Without the `dont_remember` cookie, the library would slide it.
		const token = impersonating
			.split("; ")
			.filter((cookie) => cookie.includes("session_token="))
			.join("; ");
		expect((await call("/get-session", token)).status).toBe(200);
		expect((await impersonatedRow()).expiresAt).toEqual(before.expiresAt);
	});
});

describe("request limits", () => {
	test("sign-up takes no picture", async () => {
		const response = await call("/sign-up/email", "", {
			name: "New",
			email: "new@example.com",
			password: "correct horse battery",
			image: "https://images.example.com/a.png",
		});
		expect(await response.json()).toMatchObject({
			message: "A picture cannot be set here.",
		});
	});

	test("a connection provider cannot start a sign-in", async () => {
		const response = await call("/sign-in/social", "", { provider: "github" });
		expect(response.status).toBe(403);
	});

	test("a long device scope is refused", async () => {
		const response = await call("/device/code", "", {
			client_id: "farmer-cli",
			scope: "a".repeat(201),
		});
		expect(response.status).toBe(400);
	});

	test("a large client registration is refused", async () => {
		const response = await call("/mcp/register", "", {
			client_name: "a".repeat(9000),
			redirect_uris: ["http://127.0.0.1/callback"],
		});
		expect(await response.json()).toMatchObject({
			message: "The client registration is too large.",
		});
	});

	test("an authorize query the plugin would redirect on is invalid", () => {
		expect(isAuthorizeQueryValid({ scope: "openid offline_access" })).toBe(
			true,
		);
		expect(isAuthorizeQueryValid({ scope: "openid other" })).toBe(false);
		expect(isAuthorizeQueryValid({ code_challenge_method: "S256" })).toBe(
			false,
		);
		expect(
			isAuthorizeQueryValid({
				code_challenge: "c",
				code_challenge_method: "S256",
			}),
		).toBe(true);
	});
});

test("an invitation gives no second membership", async () => {
	const createdAt = new Date();
	await db
		.insert(organization)
		.values({ id: "org-two", name: "Two", slug: "two", createdAt });
	await db.insert(member).values({
		id: "m-two",
		organizationId: "org-two",
		userId: person.id,
		role: "member",
		createdAt,
	});
	await db.insert(invitation).values({
		id: "i-two",
		organizationId: "org-two",
		email: "person@example.com",
		role: "admin",
		status: "pending",
		expiresAt: new Date(Date.now() + 86_400_000),
		inviterId: admin.id,
		createdAt,
	});
	// An accept needs a verified address.
	await db
		.update(user)
		.set({ emailVerified: true })
		.where(eq(user.id, person.id));
	const response = await call(
		"/organization/accept-invitation",
		person.cookie,
		{ invitationId: "i-two" },
	);
	expect(await response.json()).toMatchObject({
		message: "You are already in this workspace.",
	});
	const rows = await db
		.select()
		.from(member)
		.where(eq(member.organizationId, "org-two"));
	expect(rows).toHaveLength(1);
});

describe("the end of an impersonation", () => {
	const held = () =>
		db.select().from(session).where(eq(session.impersonatedBy, admin.id));
	const start = () =>
		call("/admin/impersonate-user", admin.cookie, { userId: person.id });

	test("comes with a demotion of the operator", async () => {
		await start();
		await endImpersonationsBy(admin.id);
		expect(await held()).toHaveLength(0);
	});

	// Last: the operator is banned after it.
	test("comes with a ban of the operator", async () => {
		await start();
		const other = await signUp("other@example.com");
		await db
			.update(user)
			.set({ role: "platform_admin" })
			.where(eq(user.id, other.id));
		await auth.api.banUser({
			body: { userId: admin.id },
			headers: new Headers({ cookie: other.cookie }),
		});
		expect(await held()).toHaveLength(0);
	});
});

test("parallel creates stop at the token limit", async () => {
	const ctx = { organizationId: "org", userId: person.id };
	const input = {
		name: "t",
		scope: "read",
		workspace: "all",
		expiresInDays: null,
	} as const;
	const results = await Promise.allSettled(
		Array.from({ length: MAX_API_TOKENS_PER_USER + 3 }, () =>
			apiTokensService.create(ctx, input),
		),
	);
	expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
		MAX_API_TOKENS_PER_USER,
	);
});

test("takes the body of the workspace switcher", async () => {
	const response = await call("/organization/create", person.cookie, {
		name: "Client One",
		slug: "client-one",
		timezone: "Europe/Sarajevo",
		country: "US",
		weekStartsOn: 1,
	});
	expect(response.status).toBe(200);
});
