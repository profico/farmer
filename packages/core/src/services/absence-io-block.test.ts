// A connected workspace may not edit or delete an entry absence.io booked.
// Every manual write path refuses with one typed error; a disconnected
// workspace keeps ordinary rows.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { eq } from "drizzle-orm";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import { task, timeEntry } from "../db/schema/domain";
import type { AbsenceIoApi } from "../lib/absence-client";
import { createTestDb, present, type TestDb } from "../test/harness";
import { AbsenceIoSyncedEntryError } from "./absence-io-block";
import { absenceIoService } from "./absence-io.service";
import { findTool } from "./assistant-tools";
import { agentErrorMessage, classifyServiceError } from "./error-message";
import { setAbsenceSourceForTests } from "./ports";
import { timeEntriesService } from "./time-entries.service";
import type { Ctx } from "./types";

const ORG = "aio-block-org";
const USER = "u-aio-block";
const NOW = new Date("2026-06-01T10:00:00.000Z");
const WEDNESDAY = "2026-06-03";
const ctx: Ctx = { organizationId: ORG, userId: USER };

let harness: TestDb;
let vacationId: string;
let buildId: string;

const fake: AbsenceIoApi = {
	listReasons: async () => [
		{ _id: "r-vac", name: "Time away", countsAsWork: false, isHourly: false },
	],
	listUsers: async () => [
		{ _id: "ref-user", email: "person-block@example.com", holidayIds: [] },
	],
	listAbsences: async () => [
		{
			_id: "a1",
			reasonId: "r-vac",
			assignedToId: "ref-user",
			days: [
				{
					date: `${WEDNESDAY}T00:00:00.000Z`,
					value: 1,
					weekend: false,
					holiday: false,
				},
			],
		},
	],
	listHolidays: async () => [],
};

const syncedRow = async () =>
	present(
		await db.query.timeEntry.findFirst({
			where: eq(timeEntry.userId, USER),
		}),
		"a synced row",
	);

const rowCount = async () => (await db.select().from(timeEntry)).length;

const connectAndSync = async () => {
	await absenceIoService.connect(ctx, { keyId: "key-id", key: "secret-key" });
	await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-01" });
	await absenceIoService.updateReasonMap(ctx, {
		reasons: [{ reasonId: "r-vac", taskId: vacationId, note: "" }],
	});
	await absenceIoService.syncOrganization(ctx, { now: NOW });
};

const refused = <T>(run: () => Promise<T>) =>
	expect(run()).rejects.toBeInstanceOf(AbsenceIoSyncedEntryError);

beforeAll(async () => {
	harness = await createTestDb();
	await db
		.insert(organization)
		.values({ id: ORG, name: "Block Co", slug: ORG, createdAt: new Date() });
	await db.insert(user).values({
		id: USER,
		name: USER,
		email: "person-block@example.com",
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(member).values({
		id: "m-aio-block",
		organizationId: ORG,
		userId: USER,
		role: "owner",
		createdAt: new Date(),
	});
	const seeded = await db
		.insert(task)
		.values([
			{
				scope: "site" as const,
				name: "Vacation",
				systemKey: "vacation" as const,
				isAbsence: true,
			},
			{
				scope: "organization" as const,
				organizationId: ORG,
				name: "Build",
				isAbsence: false,
			},
		])
		.returning();
	vacationId = present(seeded[0], "vacation").id;
	buildId = present(seeded[1], "build").id;
	setAbsenceSourceForTests(fake);
});

afterAll(async () => {
	setAbsenceSourceForTests(null);
	await harness.close();
});

beforeEach(async () => {
	await db.delete(timeEntry);
	await connectAndSync();
});

describe("a connected workspace", () => {
	test("refuses update, note, length, overtime and filing", async () => {
		const row = await syncedRow();
		const timeEntryId = row.id;
		await refused(() =>
			timeEntriesService.update(ctx, {
				timeEntryId,
				date: row.date,
				taskId: row.taskId,
				durationSeconds: 3600,
				overtime: false,
				fillsDay: false,
			}),
		);
		await refused(() =>
			timeEntriesService.updateDescription(ctx, {
				timeEntryId,
				description: "x",
			}),
		);
		await refused(() =>
			timeEntriesService.updateDuration(ctx, {
				timeEntryId,
				durationSeconds: 3600,
			}),
		);
		await refused(() =>
			timeEntriesService.setOvertime(ctx, { timeEntryId, overtime: true }),
		);
		await refused(() =>
			timeEntriesService.file(ctx, {
				timeEntryId,
				projectId: crypto.randomUUID(),
			}),
		);
		expect(await syncedRow()).toEqual(row);
	});

	test("refuses remove, removeAbsence and overrideAbsence", async () => {
		const { id } = await syncedRow();
		await refused(() => timeEntriesService.remove(ctx, id));
		await refused(() => timeEntriesService.removeAbsence(ctx, id));
		await refused(() =>
			timeEntriesService.overrideAbsence(ctx, {
				timeEntryId: id,
				durationSeconds: 3600,
			}),
		);
		expect(await rowCount()).toBe(1);
	});

	test("refuses a week cell write and a week cell clear", async () => {
		const cell = { date: WEDNESDAY, taskId: vacationId };
		await refused(() =>
			timeEntriesService.setWeekCell(ctx, { ...cell, durationSeconds: 3600 }),
		);
		await refused(() =>
			timeEntriesService.setWeekCell(ctx, { ...cell, durationSeconds: 0 }),
		);
		expect(await rowCount()).toBe(1);
	});

	test("copyDay and copyWeek skip a synced row and copy the rest", async () => {
		await timeEntriesService.create(ctx, {
			date: WEDNESDAY,
			taskId: buildId,
			description: "Own work",
			durationSeconds: 3600,
			overtime: false,
			fillsDay: false,
		});
		const day = await timeEntriesService.copyDay(ctx, {
			fromDate: WEDNESDAY,
			toDate: "2026-06-10",
		});
		expect(day).toEqual({ copied: 1, skipped: 1 });
		const week = await timeEntriesService.copyWeek(ctx, {
			fromWeekStart: "2026-06-01",
			toWeekStart: "2026-06-15",
		});
		expect(week.copied).toBe(1);
		expect(week.skipped).toBe(1);
		const copies = await db.query.timeEntry.findMany({
			where: eq(timeEntry.taskId, vacationId),
		});
		expect(copies).toHaveLength(1);
	});

	test("an entry the person made is still editable", async () => {
		const own = await timeEntriesService.create(ctx, {
			date: "2026-06-04",
			taskId: buildId,
			description: "Own work",
			durationSeconds: 3600,
			overtime: false,
			fillsDay: false,
		});
		await timeEntriesService.updateDescription(ctx, {
			timeEntryId: own.id,
			description: "Own work, edited",
		});
		await timeEntriesService.remove(ctx, own.id);
		expect(await rowCount()).toBe(1);
	});

	test("a row before the sync start is an ordinary row", async () => {
		const { id } = await syncedRow();
		await refused(() => timeEntriesService.remove(ctx, id));
		await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-10" });
		await timeEntriesService.remove(ctx, id);
		expect(await rowCount()).toBe(0);
	});

	test("the assistant tool and the REST API read the refusal", async () => {
		const { id } = await syncedRow();
		const remove = present(findTool("delete_time_entry"), "delete tool");
		const error = await remove
			.run(ctx, { timeEntryId: id })
			.catch((thrown: unknown) => thrown);
		expect(error).toBeInstanceOf(AbsenceIoSyncedEntryError);
		const failure = error instanceof Error ? error : new Error("not an error");
		// `refused` is 422 in the REST API; the tools show the message.
		expect(classifyServiceError(failure).kind).toBe("refused");
		expect(agentErrorMessage(failure)).toContain("absence.io");
	});
});

describe("a disconnected workspace", () => {
	test("keeps the rows as ordinary rows", async () => {
		const { id } = await syncedRow();
		await absenceIoService.disconnect(ctx);
		await timeEntriesService.updateDescription(ctx, {
			timeEntryId: id,
			description: "Mine now",
		});
		const copied = await timeEntriesService.copyDay(ctx, {
			fromDate: WEDNESDAY,
			toDate: "2026-06-10",
		});
		expect(copied.copied).toBe(1);
		await timeEntriesService.remove(ctx, id);
		expect(await rowCount()).toBe(1);
	});

	test("a reconnect does not give the old rows back to the sync's block", async () => {
		const { id } = await syncedRow();
		await absenceIoService.disconnect(ctx);
		await absenceIoService.connect(ctx, { keyId: "key-id", key: "secret-key" });
		const row = present(
			await db.query.timeEntry.findFirst({ where: eq(timeEntry.id, id) }),
			"the row",
		);
		expect(row.absenceIoId).toBeNull();
	});
});
