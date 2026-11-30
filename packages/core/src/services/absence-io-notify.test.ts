// A pass that adds or removes absence days tells each person once.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import { task, timeEntry } from "../db/schema/domain";
import type { AbsenceIoApi } from "../lib/absence-client";
import { createTestDb, present, type TestDb } from "../test/harness";
import { absenceIoService } from "./absence-io.service";
import { type NotifyEvent, setNotifyAdaptersForTests } from "./notify";
import { setAbsenceSourceForTests } from "./ports";
import type { Ctx } from "./types";

const ORG = "aio-notify-org";
const USER = "u-aio-notify";
const NOW = new Date("2026-06-01T10:00:00.000Z");
const ctx: Ctx = { organizationId: ORG, userId: USER };

let harness: TestDb;
let vacationId: string;
let remoteDays: string[] = [];
const sent: { userId: string; event: NotifyEvent }[] = [];

const fake: AbsenceIoApi = {
	listReasons: async () => [
		{ _id: "r-vac", name: "Time away", countsAsWork: false, isHourly: false },
	],
	listUsers: async () => [
		{ _id: "ref-user", email: "person-notify@example.com", holidayIds: [] },
	],
	listAbsences: async () =>
		remoteDays.length === 0
			? []
			: [
					{
						_id: "a1",
						reasonId: "r-vac",
						assignedToId: "ref-user",
						days: remoteDays.map((date) => ({
							date: `${date}T00:00:00.000Z`,
							value: 1,
							weekend: false,
							holiday: false,
						})),
					},
				],
	listHolidays: async () => [],
};

beforeAll(async () => {
	harness = await createTestDb();
	await db
		.insert(organization)
		.values({ id: ORG, name: "Notify Co", slug: ORG, createdAt: new Date() });
	await db.insert(user).values({
		id: USER,
		name: USER,
		email: "person-notify@example.com",
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(member).values({
		id: "m-aio-notify",
		organizationId: ORG,
		userId: USER,
		role: "owner",
		createdAt: new Date(),
	});
	const [vacation] = await db
		.insert(task)
		.values({
			scope: "site" as const,
			name: "Vacation",
			systemKey: "vacation" as const,
			isAbsence: true,
		})
		.returning();
	vacationId = present(vacation, "vacation").id;
	setAbsenceSourceForTests(fake);
	await absenceIoService.connect(ctx, { keyId: "k", key: "secret-key" });
	await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-01" });
	await absenceIoService.updateReasonMap(ctx, {
		reasons: [{ reasonId: "r-vac", taskId: vacationId, note: "" }],
	});
	// Slack stands for the lot: the kind goes to three channels, one message each.
	setNotifyAdaptersForTests({
		slack: async (to, event) => {
			sent.push({ userId: to.userId, event });
			return true;
		},
		push: async () => true,
		native: async () => true,
	});
});

afterAll(async () => {
	setNotifyAdaptersForTests();
	setAbsenceSourceForTests(null);
	await harness.close();
});

beforeEach(async () => {
	sent.length = 0;
	remoteDays = [];
	await db.delete(timeEntry);
});

describe("the notice of a pass", () => {
	test("one message for the added days, none for an unchanged pass", async () => {
		remoteDays = ["2026-06-03", "2026-06-04", "2026-06-05"];
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(sent).toHaveLength(1);
		const [first] = sent;
		expect(first?.userId).toBe(USER);
		expect(first?.event.kind).toBe("absence-synced");
		expect(first?.event.body).toBe("absence.io added 3 days of Vacation.");
		expect(first?.event.url).toBe(`/${ORG}/time`);

		sent.length = 0;
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(sent).toHaveLength(0);
	});

	test("a day the person booked in Farmer and absence.io replaced is told", async () => {
		await db.insert(timeEntry).values({
			organizationId: ORG,
			userId: USER,
			date: "2026-06-03",
			taskId: vacationId,
			durationSeconds: 14400,
		});
		remoteDays = ["2026-06-03"];
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(sent.map((s) => s.event.body)).toEqual([
			"absence.io added 1 day of Vacation. absence.io replaced 1 day booked in Farmer.",
		]);
	});

	test("a removed day is told, and a dry run tells nothing", async () => {
		remoteDays = ["2026-06-03", "2026-06-04"];
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		sent.length = 0;

		remoteDays = ["2026-06-03"];
		await absenceIoService.syncOrganization(ctx, { dryRun: true, now: NOW });
		expect(sent).toHaveLength(0);

		await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(sent.map((s) => s.event.body)).toEqual([
			"absence.io removed 1 day of Vacation.",
		]);
		expect(await db.select().from(timeEntry)).toHaveLength(1);
	});
});
