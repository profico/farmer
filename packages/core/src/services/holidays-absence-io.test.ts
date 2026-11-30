// The holiday calendar follows absence.io only when the workspace prefers it
// and a pass has cached a set. Otherwise Farmer's own calendar answers.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { db } from "../db";
import { absenceIoConnection } from "../db/schema/absence";
import { member, organization, user } from "../db/schema/auth";
import { task } from "../db/schema/domain";
import type { AbsenceIoApi } from "../lib/absence-client";
import { createTestDb, present, type TestDb } from "../test/harness";
import { absenceIoService } from "./absence-io.service";
import { holidaysService } from "./holidays.service";
import { setAbsenceSourceForTests } from "./ports";
import { timeEntriesService } from "./time-entries.service";
import type { Ctx } from "./types";

const ORG = "hol-aio-org";
const OTHER_ORG = "hol-aio-other";
const USER = "u-hol-aio";
const NOW = new Date("2026-03-02T10:00:00.000Z");
// Croatia has no holiday on this Friday; the company set has one.
const COMPANY_DAY = "2026-03-13";
// A Croatian public holiday that the company set leaves out.
const EPIPHANY = "2026-01-06";
// In both calendars.
const NEW_YEAR = "2026-01-01";

const fresh = (organizationId = ORG): Ctx => ({ organizationId, userId: USER });

const fake: AbsenceIoApi = {
	listReasons: async () => [],
	listUsers: async () => [
		{ _id: "ref-user", email: "person-hol@example.com", holidayIds: ["h1"] },
	],
	listAbsences: async () => [],
	listHolidays: async () => [
		{ _id: "h1", name: "Company Day", dates: [`${COMPANY_DAY}T00:00:00.000Z`] },
		{ _id: "h1", name: "New Year", dates: [`${NEW_YEAR}T00:00:00.000Z`] },
	],
};

let harness: TestDb;
let vacationId: string;

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values([
		{
			id: ORG,
			name: "Hol Co",
			slug: ORG,
			country: "HR",
			createdAt: new Date(),
		},
		{
			id: OTHER_ORG,
			name: "Plain Co",
			slug: OTHER_ORG,
			country: "HR",
			createdAt: new Date(),
		},
	]);
	await db.insert(user).values({
		id: USER,
		name: USER,
		email: "person-hol@example.com",
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(member).values({
		id: "m-hol-aio",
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
	await absenceIoService.connect(fresh(), { keyId: "k", key: "secret-key" });
	await absenceIoService.syncOrganization(fresh(), { now: NOW });
});

afterAll(async () => {
	setAbsenceSourceForTests(null);
	await harness.close();
});

const datesOf = (rows: { date: string }[]) => rows.map((row) => row.date);

describe("while Farmer's own calendar is chosen", () => {
	test("the range is date-holidays, and the alignment shows the gap", async () => {
		const set = await holidaysService.holidaySetForRange(
			fresh(),
			"2026-01-01",
			"2026-03-31",
		);
		expect(set.has(EPIPHANY)).toBe(true);
		expect(set.has(COMPANY_DAY)).toBe(false);

		const alignment = await holidaysService.holidayAlignment(fresh(), {
			year: 2026,
		});
		expect(alignment).toMatchObject({
			connected: true,
			preferred: false,
			fetched: true,
		});
		expect(datesOf(alignment.onlyInAbsenceIo)).toEqual([COMPANY_DAY]);
		expect(datesOf(alignment.onlyInFarmer)).toContain(EPIPHANY);
		expect(datesOf(alignment.onlyInFarmer)).not.toContain(NEW_YEAR);
	});

	test("a workspace with no connection has nothing to compare", async () => {
		expect(
			await holidaysService.holidayAlignment(fresh(OTHER_ORG), { year: 2026 }),
		).toEqual({
			connected: false,
			preferred: false,
			fetched: false,
			onlyInFarmer: [],
			onlyInAbsenceIo: [],
		});
	});
});

describe("while absence.io is preferred", () => {
	test("the range, the year list and absence logging use its set", async () => {
		await absenceIoService.updateSettings(fresh(), {
			holidaySource: "absence_io",
		});
		const set = await holidaysService.holidaySetForRange(
			fresh(),
			"2026-01-01",
			"2026-03-31",
		);
		expect([...set.keys()].sort()).toEqual([NEW_YEAR, COMPANY_DAY]);
		expect(datesOf(await holidaysService.listForYear(fresh(), 2026))).toEqual([
			NEW_YEAR,
			COMPANY_DAY,
		]);
		const listed = await holidaysService.listForYearWithStatus(fresh(), 2026);
		expect(datesOf(listed)).toEqual([NEW_YEAR, COMPANY_DAY]);
		expect(listed.every((row) => !row.disabled)).toBe(true);
		expect(
			(await holidaysService.holidayAlignment(fresh(), { year: 2026 }))
				.preferred,
		).toBe(true);

		const logged = await timeEntriesService.logAbsenceRange(fresh(), {
			taskId: vacationId,
			from: "2026-03-12",
			to: "2026-03-13",
			description: "",
		});
		expect(logged.booked.map((day) => day.date)).toEqual(["2026-03-12"]);
		expect(logged.skipped).toEqual([
			{ date: COMPANY_DAY, reason: "public holiday" },
		]);
	});

	test("an empty cache falls back to Farmer's calendar", async () => {
		await db
			.update(absenceIoConnection)
			.set({ holidays: [], holidaysFetchedAt: null })
			.where(eq(absenceIoConnection.organizationId, ORG));
		const set = await holidaysService.holidaySetForRange(
			fresh(),
			"2026-01-01",
			"2026-03-31",
		);
		expect(set.has(EPIPHANY)).toBe(true);
		expect(set.has(COMPANY_DAY)).toBe(false);
		const alignment = await holidaysService.holidayAlignment(fresh(), {
			year: 2026,
		});
		expect(alignment.fetched).toBe(false);
		expect(alignment.onlyInFarmer).toEqual([]);
	});

	test("a year the cache has no holiday in uses Farmer's calendar", async () => {
		await db
			.update(absenceIoConnection)
			.set({
				holidays: [{ date: COMPANY_DAY, name: "Company Day" }],
				holidaysFetchedAt: new Date(),
			})
			.where(eq(absenceIoConnection.organizationId, ORG));
		const set = await holidaysService.holidaySetForRange(
			fresh(),
			"2026-12-30",
			"2027-01-02",
		);
		expect([...set.keys()]).toEqual(["2027-01-01"]);
		expect(datesOf(await holidaysService.listForYear(fresh(), 2026))).toEqual([
			COMPANY_DAY,
		]);
		expect(datesOf(await holidaysService.listForYear(fresh(), 2027))).toContain(
			"2027-01-01",
		);
		const listed = await holidaysService.listForYearWithStatus(fresh(), 2027);
		expect(datesOf(listed)).toContain("2027-01-01");
		const alignment = await holidaysService.holidayAlignment(fresh(), {
			year: 2027,
		});
		expect(alignment.fetched).toBe(false);
		expect(alignment.onlyInFarmer).toEqual([]);
	});
});
