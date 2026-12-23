// The sweep runs every connected workspace; one failure stops no other.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import { task, timeEntry } from "../db/schema/domain";
import { AbsenceIoError, type AbsenceIoApi } from "../lib/absence-client";
import { absenceIoService } from "../services/absence-io.service";
import { setAbsenceSourceForTests } from "../services/ports";
import type { Ctx } from "../services/types";
import { createTestDb, present, type TestDb } from "../test/harness";
import {
	runAbsenceSyncOnce,
	setAbsencePassTimeoutForTests,
} from "./absence-sync";
import { type JobFailure, setJobFailureSink } from "./job-failures";

const GOOD = "aio-job-good";
const BAD = "aio-job-bad";
const NOW = new Date("2026-06-01T10:00:00.000Z");
const admin = (org: string) => `u-${org}`;
const ctxOf = (org: string): Ctx => ({
	organizationId: org,
	userId: admin(org),
});

const fake: AbsenceIoApi = {
	listReasons: async () => [
		{ _id: "r-vac", name: "Time away", countsAsWork: false, isHourly: false },
	],
	listUsers: async (credentials) => {
		if (credentials.keyId === BAD) {
			throw new AbsenceIoError("auth", "absence.io refused the key");
		}
		return [{ _id: "ref-user", email: `${GOOD}@example.com`, holidayIds: [] }];
	},
	listAbsences: async () => [
		{
			_id: "a1",
			reasonId: "r-vac",
			assignedToId: "ref-user",
			days: [
				{
					date: "2026-06-03T00:00:00.000Z",
					value: 1,
					weekend: false,
					holiday: false,
				},
			],
		},
	],
	listHolidays: async () => [],
};

let harness: TestDb;
const failures: JobFailure[] = [];

const connect = async (org: string, vacationId: string) => {
	const ctx = ctxOf(org);
	await absenceIoService.connect(ctx, { keyId: org, key: "secret-key" });
	await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-01" });
	await absenceIoService.updateReasonMap(ctx, {
		reasons: [{ reasonId: "r-vac", taskId: vacationId, note: "" }],
	});
};

beforeAll(async () => {
	harness = await createTestDb();
	// The bad workspace comes first, so the sweep meets its failure first.
	for (const org of [BAD, GOOD]) {
		await db
			.insert(organization)
			.values({ id: org, name: org, slug: org, createdAt: new Date() });
		await db.insert(user).values({
			id: admin(org),
			name: org,
			email: `${org}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		await db.insert(member).values({
			id: `m-${org}`,
			organizationId: org,
			userId: admin(org),
			role: "owner",
			createdAt: new Date(),
		});
	}
	const [vacation] = await db
		.insert(task)
		.values({
			scope: "site" as const,
			name: "Vacation",
			systemKey: "vacation" as const,
			isAbsence: true,
		})
		.returning();
	setAbsenceSourceForTests(fake);
	for (const org of [BAD, GOOD]) {
		await connect(org, present(vacation, "vacation").id);
	}
	setJobFailureSink((failure) => failures.push(failure));
});

afterAll(async () => {
	setJobFailureSink(null);
	setAbsenceSourceForTests(null);
	await harness.close();
});

describe("the absence sync sweep", () => {
	test("syncs the good workspace, reports the bad one, and goes on", async () => {
		const summary = await runAbsenceSyncOnce({ now: NOW });
		expect(summary).toEqual({ organizations: 2, synced: 1, failed: 1 });
		expect(failures.map((f) => [f.job, f.organizationId])).toEqual([
			["absence-sync", BAD],
		]);
		const rows = await db.select().from(timeEntry);
		expect(rows.map((row) => row.organizationId)).toEqual([GOOD]);
	});

	test("gives up on a pass that does not end", async () => {
		setAbsencePassTimeoutForTests(200);
		setAbsenceSourceForTests({
			...fake,
			listUsers: (credentials) =>
				credentials.keyId === BAD
					? new Promise(() => undefined)
					: fake.listUsers(credentials),
		});
		try {
			const summary = await runAbsenceSyncOnce({ now: NOW });
			expect(summary).toEqual({ organizations: 2, synced: 1, failed: 1 });
			// The one that waited longest goes first, so the stopped pass is last.
			expect(await absenceIoService.connectedOrganizationIds()).toEqual([
				GOOD,
				"aio-job-bad",
			]);
		} finally {
			setAbsencePassTimeoutForTests();
			setAbsenceSourceForTests(fake);
		}
	});
});
