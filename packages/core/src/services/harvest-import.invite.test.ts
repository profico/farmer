// The Harvest import with several organizations on the instance: each person
// becomes a placeholder with a PENDING CLAIM, whether or not a user holds the
// address. The people list comes from the importing org's admin, so it is not
// the person's consent: the person uses the org only after they accept it
// (import-claims.service.ts). In single-org mode a listed address still
// attaches the user directly (harvest-import.test.ts).
//
//   1. NO ANSWER SAYS WHETHER AN ADDRESS HAS AN ACCOUNT. The result of
//      `start`, the ids, the invitations and the snapshot are the same for an
//      address with an account and for one without (issue #158).
//   2. NO MEMBERSHIP WITHOUT CONSENT. The `member` row carries a pending claim.
//   3. THE HOURS ARE WRITTEN NOW, and a second run matches the person.
//   4. UNDO REMOVES ONLY WHAT THE RUN MADE.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq } from "drizzle-orm";

import { db } from "../db";
import { auditEvent } from "../db/schema/audit";
import {
	account,
	invitation,
	member,
	organization,
	user,
} from "../db/schema/auth";
import { timeEntry } from "../db/schema/domain";
import { importMapping, importPendingPerson } from "../db/schema/import";
import { memberProfile, teamLeadPerson } from "../db/schema/people";
import { placeholderEmail } from "../lib/import-placeholder";
import { setInstanceSettingsForTests } from "../lib/instance-settings";
import type { HarvestStartInput } from "../schema/harvest-import";
import { createTestDb, present, type TestDb } from "../test/harness";
import { shownNameOf } from "./claim-name";
import { harvestImportService } from "./harvest-import.service";
import { importClaimsService } from "./import-claims.service";
import { membersService } from "./members.service";
import type { Ctx } from "./types";

const ORG = "hv-org";
const OTHER_ORG = "hv-other";
const ADMIN = "u-hv-admin";
/** A user of another org who has signed in, whose address the people list
 *  holds. */
const OUTSIDER = "u-hv-outsider";
const OUTSIDER_EMAIL = "outsider@example.com";
/** A user nobody holds and who never signed in. */
const LONER = "u-hv-loner";
const LONER_EMAIL = "loner@example.com";
/** A user whose address a guess happens to hit. */
const GUESSED = "u-hv-guessed";
const GUESSED_EMAIL = "guessed@example.com";

const admin: Ctx = { organizationId: ORG, userId: ADMIN };

let harness: TestDb;
let taskId: string;

/** The settings a developer's `.env` may hold. Removed for this file, so a
 *  local run is the same run as CI. */
const ENV_NAMES = [
	"BETTER_AUTH_URL",
	"EMAIL_PROVIDER",
	"RESEND_API_KEY",
	"SMTP_HOST",
	"SMTP_PORT",
	"SMTP_USER",
	"SMTP_PASS",
	"SINGLE_ORG_SLUG",
] as const;
const savedEnv = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));

const person = (
	sourceKey: string,
	email: string,
	extra: Partial<{ emailListed: boolean; emailConfirmed: boolean }> = {},
) => ({
	action: "create" as const,
	sourceKey,
	name: sourceKey,
	email,
	emailListed: true,
	emailConfirmed: true,
	role: "member" as const,
	type: "employee_billable" as const,
	startDate: "2024-01-01",
	archivedOn: null,
	...extra,
});

const plan = (
	people: HarvestStartInput["people"],
	tasks: HarvestStartInput["tasks"] = [
		{ action: "match", sourceKey: "Paid Leave", localId: taskId },
	],
): HarvestStartInput => ({
	runId: crypto.randomUUID(),
	source: "harvest",
	cutoffDate: "2025-04-01",
	clients: [],
	tasks,
	projects: [],
	people,
	projectMembers: [],
});

const membershipOf = (userId: string, org = ORG) =>
	db.query.member.findFirst({
		where: and(eq(member.organizationId, org), eq(member.userId, userId)),
	});

const profileOf = (userId: string) =>
	db.query.memberProfile.findFirst({
		where: and(
			eq(memberProfile.organizationId, ORG),
			eq(memberProfile.userId, userId),
		),
	});

const placeholderOf = async (email: string) => {
	const [row] = await db
		.select({ userId: importPendingPerson.userId })
		.from(importPendingPerson)
		.where(eq(importPendingPerson.email, email));
	return present(row, `the pending row of ${email}`).userId;
};

beforeAll(async () => {
	for (const name of ENV_NAMES) delete process.env[name];
	setInstanceSettingsForTests({});
	harness = await createTestDb();

	await db.insert(organization).values(
		[ORG, OTHER_ORG].map((id) => ({
			id,
			name: id,
			slug: id,
			timezone: "UTC",
			createdAt: new Date(),
		})),
	);
	await db.insert(user).values([
		{
			id: ADMIN,
			name: "Admin",
			email: "admin@example.com",
			emailVerified: true,
		},
		{
			id: OUTSIDER,
			name: "Outsider",
			email: OUTSIDER_EMAIL,
			emailVerified: true,
		},
		{ id: LONER, name: "Loner", email: LONER_EMAIL, emailVerified: true },
		{
			id: GUESSED,
			name: "Guessed",
			email: GUESSED_EMAIL,
			emailVerified: true,
		},
	]);
	await db.insert(member).values([
		{
			id: "m-hv-admin",
			organizationId: ORG,
			userId: ADMIN,
			role: "admin",
			createdAt: new Date(),
		},
		{
			id: "m-hv-outsider",
			organizationId: OTHER_ORG,
			userId: OUTSIDER,
			role: "member",
			createdAt: new Date(),
		},
	]);
	await db.insert(account).values({
		id: "acc-hv-outsider",
		accountId: "google-outsider",
		providerId: "google",
		userId: OUTSIDER,
		updatedAt: new Date(),
	});
	taskId = present(
		await db.query.task.findFirst({
			where: (t, { eq: is }) => is(t.systemKey, "paid_leave"),
		}),
		"Paid Leave (migration 0038)",
	).id;
});

afterAll(async () => {
	setInstanceSettingsForTests(undefined);
	for (const [name, value] of savedEnv) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	await harness.close();
});

describe("harvest import with several organizations", () => {
	let runId: string;

	test("an existing user gets a placeholder, like an address with no account", async () => {
		const result = await harvestImportService.start(
			admin,
			plan([
				person("out", OUTSIDER_EMAIL),
				person("lone", LONER_EMAIL),
				person("fresh", "fresh@example.com"),
			]),
		);
		runId = result.runId;
		// One answer for all three: nothing tells the user that exists.
		expect(result.created.people).toBe(3);
		expect(result.created.invited).toBe(0);
		expect(result.invited).toEqual([]);

		for (const [id, email] of [
			[OUTSIDER, OUTSIDER_EMAIL],
			[LONER, LONER_EMAIL],
			[null, "fresh@example.com"],
		] as const) {
			const made = present(
				await db.query.user.findFirst({
					where: eq(user.id, await placeholderOf(email)),
				}),
				"the made user",
			);
			expect(made.email).toBe(placeholderEmail(made.id));
			expect(made.emailVerified).toBe(false);
			expect((await profileOf(made.id))?.claimPendingSince).toBeInstanceOf(
				Date,
			);
			// The account is not touched, so its id says nothing.
			if (id) expect(await membershipOf(id)).toBeUndefined();
		}
		expect(
			await db.query.user.findFirst({
				where: eq(user.email, "fresh@example.com"),
			}),
		).toBeUndefined();

		// No invitation, no email, no `member.invited` row for any of them.
		expect(
			await db
				.select({ id: invitation.id })
				.from(invitation)
				.where(eq(invitation.organizationId, ORG)),
		).toEqual([]);
		expect(
			await db
				.select({ id: auditEvent.id })
				.from(auditEvent)
				.where(
					and(
						eq(auditEvent.organizationId, ORG),
						eq(auditEvent.kind, "member.invited"),
					),
				),
		).toEqual([]);
	});

	test("a guessed address of an existing user gets the same answer", async () => {
		// Refusing it would tell the admin that the address has an account.
		const guess = (email: string) =>
			harvestImportService.start(
				admin,
				plan(
					[
						person(`guess ${email}`, email, {
							emailListed: false,
							emailConfirmed: false,
						}),
					],
					[],
				),
			);
		const withAccount = await guess(GUESSED_EMAIL);
		const without = await guess("nobody.guessed@example.com");
		expect(withAccount.created).toEqual(without.created);
		expect(withAccount.invited).toEqual(without.invited);
		await harvestImportService.undo(admin, { runId: without.runId });
		await harvestImportService.undo(admin, { runId: withAccount.runId });
	});

	test("the snapshot does not say that a user holds the address", async () => {
		const snap = await harvestImportService.snapshot(admin, {
			from: "2025-01-01",
			to: "2025-12-31",
			emails: [],
		});
		const outsider = present(
			snap.members.find((m) => m.email === OUTSIDER_EMAIL),
			"the imported member",
		);
		expect(outsider.userId).toBe(await placeholderOf(OUTSIDER_EMAIL));
		expect(outsider.hasAccount).toBe(false);
		expect(snap.members.some((m) => m.invited)).toBe(false);
	});

	test("the person's hours are written at once", async () => {
		const result = await harvestImportService.importDays(admin, {
			runId,
			days: [
				{
					personSourceKey: "out",
					date: "2025-03-03",
					rows: [
						{
							key: "o1",
							projectSourceKey: null,
							taskSourceKey: "Paid Leave",
							description: "row o1",
							durationSeconds: 3600,
							overtime: false,
						},
					],
				},
			],
		});
		expect(result.inserted).toBe(1);
		const rows = await db
			.select({ userId: timeEntry.userId })
			.from(timeEntry)
			.where(eq(timeEntry.organizationId, ORG));
		expect(rows).toEqual([{ userId: await placeholderOf(OUTSIDER_EMAIL) }]);
	});

	test("a second run matches the person", async () => {
		const again = await harvestImportService.start(
			admin,
			plan(
				[
					{
						action: "match",
						sourceKey: "out",
						localId: await placeholderOf(OUTSIDER_EMAIL),
						startDate: null,
					},
				],
				[],
			),
		);
		expect(again.created.people).toBe(0);
		await harvestImportService.undo(admin, { runId: again.runId });
	});

	test("undo removes the made users and keeps the accounts", async () => {
		const before = await placeholderOf(OUTSIDER_EMAIL);
		await harvestImportService.undo(admin, { runId });
		expect(await membershipOf(before)).toBeUndefined();
		expect(await membershipOf(OUTSIDER, OTHER_ORG)).toBeDefined();
		expect(
			await db
				.select({ id: timeEntry.id })
				.from(timeEntry)
				.where(eq(timeEntry.organizationId, ORG)),
		).toEqual([]);
		for (const id of [OUTSIDER, LONER]) {
			expect(
				await db.query.user.findFirst({ where: eq(user.id, id) }),
			).toBeDefined();
		}
		expect(
			await db.query.user.findFirst({ where: eq(user.id, before) }),
		).toBeUndefined();

		// A new run gives a new id, with an account or without one.
		const again = await harvestImportService.start(
			admin,
			plan([person("out", OUTSIDER_EMAIL)], []),
		);
		expect(await placeholderOf(OUTSIDER_EMAIL)).not.toBe(before);
		await harvestImportService.undo(admin, { runId: again.runId });
	});
});

describe("what the org sees of a pending claim", () => {
	const GUESS_NAME = "Imported Name";
	const guess = (email: string) =>
		harvestImportService.start(admin, {
			...plan(
				[
					{
						...person(`key ${email}`, email, {
							emailListed: false,
							emailConfirmed: false,
						}),
						name: GUESS_NAME,
					},
				],
				[],
			),
			runId: crypto.randomUUID(),
		});

	/** Everything the org reads about the person, without the ids and the
	 *  address that differ by construction. */
	const seenOf = async (email: string) => {
		const roster = await membersService.roster(admin);
		const row = present(
			roster.members.find((m) => m.user.email === email),
			"the roster row",
		);
		const directory = (await membersService.directory(admin)).find(
			(d) => d.userId === row.userId,
		);
		const listed = present(
			(await membersService.list(admin)).find((p) => p.userId === row.userId),
			"the list row",
		);
		return {
			rosterName: row.user.name,
			rosterImage: row.user.image,
			directory: { name: directory?.name, image: directory?.image },
			listName: listed.name,
			emailUnconfirmed: listed.emailUnconfirmed,
			claimPending: listed.claimPending,
		};
	};

	test("a found user and a made user look the same, then the real name shows", async () => {
		await db
			.update(user)
			.set({ image: "https://example.com/real.png" })
			.where(eq(user.id, GUESSED));
		const found = await guess(GUESSED_EMAIL);
		const made = await guess("made.same@example.com");
		const seenFound = await seenOf(GUESSED_EMAIL);
		const seenMade = await seenOf("made.same@example.com");
		expect(seenFound).toEqual(seenMade);
		expect(seenFound.rosterName).toBe(GUESS_NAME);
		expect(seenFound.rosterImage).toBeNull();

		// An audit label written for a pending person carries the claim name.
		const pending = await placeholderOf(GUESSED_EMAIL);
		await membersService.setStartDate(admin, pending, "2024-02-02");
		const audit = await db
			.select({ label: auditEvent.targetLabel })
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.organizationId, ORG),
					eq(auditEvent.subjectUserId, pending),
				),
			);
		expect(audit.length).toBeGreaterThan(0);
		expect(audit.every((a) => a.label === GUESS_NAME)).toBe(true);

		// After the person accepts, the org sees the account as it is.
		await membersService.confirmEmail(admin, pending);
		await importClaimsService.accept({ organizationId: ORG, userId: GUESSED });
		const accepted = await seenOf(GUESSED_EMAIL);
		expect(accepted.rosterName).toBe("Guessed");
		expect(accepted.claimPending).toBe(false);

		// Undo keeps the person who accepted, and removes the pending made user.
		await harvestImportService.undo(admin, { runId: made.runId });
		await harvestImportService.undo(admin, { runId: found.runId });
		expect(await membershipOf(GUESSED)).toBeDefined();
		expect((await profileOf(GUESSED))?.claimPendingSince).toBeNull();
	});
});

describe("a person who declined a claim", () => {
	test("keeps the claim name, gets a new claim on re-import, and undo cleans up", async () => {
		const first = await harvestImportService.start(
			admin,
			plan([person("dec one", LONER_EMAIL)], []),
		);
		const placeholder = await placeholderOf(LONER_EMAIL);
		const loner = { organizationId: ORG, userId: LONER };
		await importClaimsService.decline({
			...loner,
			actor: { via: "api_token", ip: "10.0.0.1", userAgent: "agent" },
		});

		// The org's history shows the import's name, and nothing of the account.
		expect(await shownNameOf(db, ORG, placeholder)).toBe("dec one");
		const declined = await db
			.select({
				label: auditEvent.targetLabel,
				actorUserId: auditEvent.actorUserId,
				actorName: auditEvent.actorName,
				ip: auditEvent.ip,
				userAgent: auditEvent.userAgent,
			})
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.organizationId, ORG),
					eq(auditEvent.kind, "member.claim_declined"),
					eq(auditEvent.subjectUserId, placeholder),
				),
			);
		expect(declined).toEqual([
			{
				label: "dec one",
				actorUserId: null,
				actorName: null,
				ip: null,
				userAgent: null,
			},
		]);

		// A re-import makes a pending claim again, not a full member.
		const second = await harvestImportService.start(
			admin,
			plan([person("dec two", LONER_EMAIL)], []),
		);
		expect(await placeholderOf(LONER_EMAIL)).toBe(placeholder);
		const profile = await profileOf(placeholder);
		expect(profile?.claimPendingSince).toBeInstanceOf(Date);
		expect(profile?.claimName).toBe("dec two");

		// Declined again, then undo removes the profile and the lead list row.
		await importClaimsService.decline(loner);
		await db.insert(teamLeadPerson).values({
			organizationId: ORG,
			leadUserId: ADMIN,
			personUserId: placeholder,
		});
		await harvestImportService.undo(admin, { runId: second.runId });
		expect(await profileOf(placeholder)).toBeUndefined();
		expect(
			await db
				.select({ id: teamLeadPerson.id })
				.from(teamLeadPerson)
				.where(eq(teamLeadPerson.personUserId, placeholder)),
		).toEqual([]);
		expect(first.runId).not.toBe(second.runId);
	});

	test("a removed pending member who is invited is not listed", async () => {
		// A claim that an earlier version made under the account itself.
		const run = await harvestImportService.start(admin, plan([], []));
		await db.insert(importMapping).values({
			organizationId: ORG,
			runId: run.runId,
			kind: "person",
			sourceKey: "old claim",
			localId: LONER,
			created: true,
		});
		await db
			.insert(memberProfile)
			.values({ organizationId: ORG, userId: LONER, claimName: "Old Claim" })
			.onConflictDoUpdate({
				target: [memberProfile.organizationId, memberProfile.userId],
				set: { claimName: "Old Claim" },
			});
		await db.insert(invitation).values({
			id: "inv-hv-old",
			organizationId: ORG,
			email: LONER_EMAIL,
			role: "member",
			status: "pending",
			expiresAt: new Date(Date.now() + 86_400_000),
			inviterId: ADMIN,
		});
		const snap = await harvestImportService.snapshot(admin, {
			from: "2025-01-01",
			to: "2025-12-31",
			emails: [],
		});
		expect(snap.members.filter((m) => m.invited)).toEqual([]);
	});
});
