// The absence.io sync against PGLite and an in-memory source.
//
// The properties that matter: a second pass changes nothing, a read that fails
// never removes a row, and a locked month is never touched.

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
import { absenceIoConnection } from "../db/schema/absence";
import { auditEvent } from "../db/schema/audit";
import { member, organization, user } from "../db/schema/auth";
import { task, timeEntry } from "../db/schema/domain";
import { memberWorkingHoursDay } from "../db/schema/schedule";
import { orgSettings } from "../db/schema/settings";
import { AbsenceIoError, type AbsenceIoApi } from "../lib/absence-client";
import { createTestDb, present, type TestDb } from "../test/harness";
import { absenceIoService } from "./absence-io.service";
import { AccessError } from "./access.service";
import { setAbsenceSourceForTests } from "./ports";
import type { Ctx } from "./types";

const ORG = "aio-org";
const ADMIN = "u-aio-admin";
const PART = "u-aio-part";
const NOW = new Date("2026-06-01T10:00:00.000Z");
const ctx: Ctx = { organizationId: ORG, userId: ADMIN };

let harness: TestDb;
let vacationId: string;
let sickId: string;
let devId: string;

type FakeAbsence = {
	_id: string;
	reasonId: string;
	assignedToId: string;
	days: { date: string; value: number; weekend: boolean; holiday: boolean }[];
};

// User refs: "ref-admin", "ref-part", "ref-stranger".
type Remote = {
	absences: FakeAbsence[];
	failWith: AbsenceIoError | null;
	beforeCommit: (() => Promise<void>) | null;
};
const remote: Remote = {
	absences: [],
	failWith: null,
	beforeCommit: null,
};

const fake: AbsenceIoApi = {
	listReasons: async () => [
		{ _id: "r-vac", name: "Time away", countsAsWork: false, isHourly: false },
		{ _id: "r-sick", name: "Unwell", countsAsWork: false, isHourly: true },
		{ _id: "r-other", name: "Other", countsAsWork: true, isHourly: false },
	],
	listUsers: async () => {
		if (remote.failWith) throw remote.failWith;
		return [
			{
				_id: "ref-admin",
				email: "Person-Admin@Example.com",
				holidayIds: ["h1"],
			},
			{ _id: "ref-part", email: "person-part@example.com", holidayIds: [] },
			{ _id: "ref-stranger", email: "stranger@example.com", holidayIds: [] },
		];
	},
	listAbsences: async (_credentials, query) =>
		remote.absences
			.filter((row) => query.reasonIds.includes(row.reasonId))
			.filter((row) =>
				row.days.some(
					(d) =>
						d.date.slice(0, 10) >= query.from &&
						d.date.slice(0, 10) <= query.to,
				),
			),
	listHolidays: async () => {
		// The pass has planned and not yet written: a rival pass can land here.
		await remote.beforeCommit?.();
		return holidaySet;
	},
};

const holidaySet = [
	{ _id: "h1", name: "Founders Day", dates: ["2026-12-24T00:00:00.000Z"] },
	{
		_id: "h2",
		name: "Founders Day copy",
		dates: ["2026-12-24T00:00:00.000Z"],
	},
];

const day = (
	date: string,
	extra: Partial<FakeAbsence["days"][number]> = {},
) => ({
	date: `${date}T00:00:00.000Z`,
	value: 1,
	weekend: false,
	holiday: false,
	...extra,
});

const absence = (
	id: string,
	who: string,
	dates: string[],
	reasonId = "r-vac",
): FakeAbsence => ({
	_id: id,
	reasonId,
	assignedToId: who,
	days: dates.map((date) => day(date)),
});

const rows = (userId = ADMIN) =>
	db.query.timeEntry.findMany({
		where: eq(timeEntry.userId, userId),
		orderBy: (t, { asc }) => [asc(t.date)],
	});

const pass = async (opts: { dryRun?: boolean } = {}) => {
	const result = await absenceIoService.syncOrganization(ctx, {
		...opts,
		now: NOW,
	});
	return present(
		result.ok ? result : null,
		`a pass: ${result.ok ? "" : result.error}`,
	);
};

beforeAll(async () => {
	harness = await createTestDb();
	await db
		.insert(organization)
		.values({ id: ORG, name: "Sync Co", slug: ORG, createdAt: new Date() });
	await db.insert(user).values(
		[
			[ADMIN, "person-admin@example.com"],
			[PART, "person-part@example.com"],
		].map(([id = "", email = ""]) => ({
			id,
			name: id,
			email,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(member).values([
		{
			id: "m-aio-admin",
			organizationId: ORG,
			userId: ADMIN,
			role: "owner",
			createdAt: new Date(),
		},
		{
			id: "m-aio-part",
			organizationId: ORG,
			userId: PART,
			role: "member",
			createdAt: new Date(),
		},
	]);
	// A part-time person: four hours, Monday to Friday.
	await db.insert(memberWorkingHoursDay).values(
		[1, 2, 3, 4, 5].map((dayOfWeek) => ({
			organizationId: ORG,
			userId: PART,
			dayOfWeek,
			enabled: true,
			startTime: "09:00",
			endTime: "13:00",
		})),
	);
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
				scope: "site" as const,
				name: "Sick Leave",
				systemKey: "sick" as const,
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
	sickId = present(seeded[1], "sick").id;
	devId = present(seeded[2], "build").id;

	setAbsenceSourceForTests(fake);
	await absenceIoService.connect(ctx, {
		keyId: "key-id",
		key: "super-secret-key",
	});
	await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-01" });
	await absenceIoService.updateReasonMap(ctx, {
		reasons: [
			{ reasonId: "r-vac", taskId: vacationId, note: "Booked in absence.io" },
			{ reasonId: "r-sick", taskId: sickId, note: "" },
			{ reasonId: "r-other", taskId: null, note: "" },
		],
	});
});

afterAll(async () => {
	setAbsenceSourceForTests(null);
	await harness.close();
});

beforeEach(async () => {
	await db.delete(timeEntry);
	await db.delete(orgSettings);
	remote.absences = [];
	remote.failWith = null;
	remote.beforeCommit = null;
});

describe("the pass", () => {
	test("books the full day target and a second pass changes nothing", async () => {
		remote.absences = [
			absence("a1", "ref-admin", ["2026-06-03", "2026-06-04"]),
		];
		const first = await pass();
		expect(first.counts.added).toBe(2);
		const booked = await rows();
		expect(
			booked.map((r) => [
				r.date,
				r.durationSeconds,
				r.description,
				r.absenceIoId,
			]),
		).toEqual([
			["2026-06-03", 28800, "Booked in absence.io", "a1"],
			["2026-06-04", 28800, "Booked in absence.io", "a1"],
		]);
		const second = await pass();
		expect(second.counts).toMatchObject({
			added: 0,
			changed: 0,
			removed: 0,
			replaced: 0,
		});
		expect(await rows()).toEqual(booked);
	});

	test("an unmapped reason syncs nothing", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"], "r-other")];
		await pass();
		expect(await rows()).toHaveLength(0);
	});

	test("a cancelled absence removes its rows", async () => {
		remote.absences = [
			absence("a1", "ref-admin", ["2026-06-03", "2026-06-04"]),
		];
		await pass();
		remote.absences = [absence("a1", "ref-admin", ["2026-06-04"])];
		const second = await pass();
		expect(second.counts.removed).toBe(1);
		expect((await rows()).map((r) => r.date)).toEqual(["2026-06-04"]);
		remote.absences = [];
		await pass();
		expect(await rows()).toHaveLength(0);
	});

	test("a changed task or note updates the row in place", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		const before = present((await rows())[0], "row");
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"], "r-sick")];
		const second = await pass();
		expect(second.counts.changed).toBe(1);
		const after = present((await rows())[0], "row");
		expect([after.id, after.taskId, after.description]).toEqual([
			before.id,
			sickId,
			"",
		]);
	});

	test("a weekend, a holiday and a non-working day get no entry", async () => {
		remote.absences = [
			{
				...absence("a1", "ref-admin", []),
				days: [
					day("2026-06-02", { holiday: true }),
					day("2026-06-03"),
					day("2026-06-06", { weekend: true }),
					day("2026-06-07"),
					day("2026-06-05", { value: 0 }),
				],
			},
		];
		await pass();
		// Sunday is a day absence.io did not flag but Farmer does not work.
		expect((await rows()).map((r) => r.date)).toEqual(["2026-06-03"]);
	});

	test("a 24 hour hourly day books only the day target", async () => {
		remote.absences = [
			{
				...absence("a1", "ref-admin", [], "r-sick"),
				days: [
					day("2026-06-03", { value: 24 }),
					day("2026-06-04", { value: 3 }),
				],
			},
		];
		await pass();
		expect((await rows()).map((r) => r.durationSeconds)).toEqual([
			28800, 28800,
		]);
	});

	test("a part-time person books their own target", async () => {
		remote.absences = [absence("a1", "ref-part", ["2026-06-03"])];
		await pass();
		expect((await rows(PART)).map((r) => r.durationSeconds)).toEqual([14400]);
	});

	test("a manual absence on a synced day is replaced and worked time stays", async () => {
		await db.insert(timeEntry).values([
			{
				organizationId: ORG,
				userId: ADMIN,
				date: "2026-06-03",
				taskId: vacationId,
				durationSeconds: 14400,
			},
			{
				organizationId: ORG,
				userId: ADMIN,
				date: "2026-06-03",
				taskId: devId,
				durationSeconds: 7200,
			},
		]);
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		const result = await pass();
		expect(result.counts.replaced).toBe(1);
		const left = await rows();
		expect(left.map((r) => [r.taskId, r.absenceIoId])).toEqual(
			expect.arrayContaining([
				[devId, null],
				[vacationId, "a1"],
			]),
		);
		expect(left).toHaveLength(2);
	});

	test("a synced day takes back the calendar's meetings, not an edited one", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		// Meetings that land after the absence: the next pass still sees them.
		const meeting = (calendarEventId: string, syncedDescription: string) => ({
			organizationId: ORG,
			userId: ADMIN,
			date: "2026-06-03",
			taskId: devId,
			durationSeconds: 900,
			description: "Standup",
			calendarEventId,
			syncedDate: "2026-06-03",
			syncedDurationSeconds: 900,
			syncedDescription,
		});
		await db
			.insert(timeEntry)
			.values([meeting("ev-1", "Standup"), meeting("ev-2", "Old title")]);
		await pass();
		expect((await rows()).map((r) => r.calendarEventId).sort()).toEqual([
			"ev-2",
			null,
		]);
	});

	test("a locked month writes nothing and reports the day held back", async () => {
		await db
			.insert(orgSettings)
			.values({ organizationId: ORG, automationLockedThrough: "2026-06-30" });
		remote.absences = [
			absence("a1", "ref-admin", ["2026-06-03", "2026-07-01"]),
		];
		const result = await pass();
		expect(result.counts).toMatchObject({ added: 1, heldBack: 1 });
		expect((await rows()).map((r) => r.date)).toEqual(["2026-07-01"]);
		const status = present(await absenceIoService.status(ctx), "status");
		expect(status.heldBack).toEqual([
			{ userId: ADMIN, date: "2026-06-03", why: "locked_month" },
		]);
	});

	test("a locked day is not removed when absence.io drops it", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		await db
			.insert(orgSettings)
			.values({ organizationId: ORG, automationLockedThrough: "2026-06-30" });
		remote.absences = [];
		const result = await pass();
		expect(result.counts).toMatchObject({ removed: 0, heldBack: 1 });
		expect(await rows()).toHaveLength(1);
	});

	test("a future day is written", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-09-01"])];
		await pass();
		expect((await rows()).map((r) => r.date)).toEqual(["2026-09-01"]);
	});

	test("a day with no room is held back, not thrown", async () => {
		await db.insert(timeEntry).values({
			organizationId: ORG,
			userId: ADMIN,
			date: "2026-06-03",
			taskId: devId,
			durationSeconds: 20 * 3600,
		});
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		const result = await pass();
		expect(result.counts).toMatchObject({ added: 0, heldBack: 1 });
		expect(result.plan.heldBack[0]?.why).toBe("day_full");
	});

	test("an unmatched person is reported by email and booked nowhere", async () => {
		remote.absences = [absence("a1", "ref-stranger", ["2026-06-03"])];
		const result = await pass();
		expect(result.plan.unmatched).toEqual(["stranger@example.com"]);
		expect(await rows()).toHaveLength(0);
		const status = present(await absenceIoService.status(ctx), "status");
		expect(status.unmatched).toEqual(["stranger@example.com"]);
	});

	test("matches an email in any letter case", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		expect(await rows()).toHaveLength(1);
	});

	test("caches the holidays, one entry per date", async () => {
		await pass();
		const cached = await absenceIoService.cachedHolidays(ctx);
		expect(cached.fetched).toBe(true);
		expect(cached.holidays).toEqual([
			{ date: "2026-12-24", name: "Founders Day" },
		]);
	});
});

describe("the data-loss guard", () => {
	test("a failed read removes nothing and records the error", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		remote.failWith = new AbsenceIoError("http", "absence.io answered 500");
		const result = await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(result).toEqual({ ok: false, error: "absence.io answered 500" });
		expect(await rows()).toHaveLength(1);
		const status = present(await absenceIoService.status(ctx), "status");
		expect(status.lastError).toBe("absence.io answered 500");
		// The next good pass clears it.
		remote.failWith = null;
		await pass();
		expect(
			present(await absenceIoService.status(ctx), "status").lastError,
		).toBeNull();
	});
});

// Monday to Friday, two weeks from the first of June 2026.
const TWO_WEEKS = [
	...[1, 2, 3, 4, 5].map((d) => `2026-06-0${String(d)}`),
	...[8, 9, 10, 11, 12].map((d) => `2026-06-${String(d).padStart(2, "0")}`),
];

describe("the mass-removal guards", () => {
	// A function: the task ids exist only after `beforeAll`.
	const map = () => [
		{ reasonId: "r-vac", taskId: vacationId, note: "Booked in absence.io" },
		{ reasonId: "r-sick", taskId: sickId, note: "" },
		{ reasonId: "r-other", taskId: null, note: "" },
	];

	test("an empty map with no synced rows is a clean pass", async () => {
		await absenceIoService.updateReasonMap(ctx, { reasons: [] });
		const result = await absenceIoService.syncOrganization(ctx, { now: NOW });
		await absenceIoService.updateReasonMap(ctx, { reasons: map() });
		expect(result.ok).toBe(true);
		const status = present(await absenceIoService.status(ctx), "status");
		expect([status.lastError, status.unmapped]).toEqual([null, false]);
	});

	test("an empty map keeps synced rows and says so, with no error", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		await absenceIoService.updateReasonMap(ctx, { reasons: [] });
		const result = await absenceIoService.syncOrganization(ctx, { now: NOW });
		await absenceIoService.updateReasonMap(ctx, { reasons: map() });
		expect(result.ok).toBe(true);
		expect(await rows()).toHaveLength(1);
		const status = present(await absenceIoService.status(ctx), "status");
		expect([status.lastError, status.unmapped]).toEqual([null, true]);
		// The next pass with a map clears the note.
		await pass();
		expect(present(await absenceIoService.status(ctx), "status").unmapped).toBe(
			false,
		);
	});

	test("a pass that removes most synced days waits for a confirmation", async () => {
		remote.absences = [absence("a1", "ref-admin", TWO_WEEKS)];
		await pass();
		expect(await rows()).toHaveLength(10);
		remote.absences = [];
		const stopped = await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(stopped).toMatchObject({
			ok: false,
			error: expect.stringContaining("Sync paused"),
			quiet: false,
		});
		expect(await rows()).toHaveLength(10);
		const status = present(await absenceIoService.status(ctx), "status");
		expect(status.needsConfirm).toBe(true);
		expect(status.pendingRemoval).toEqual({ removing: 10, of: 10 });
		// The job's path stays unconfirmed, and the repeat is quiet.
		const repeat = await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(repeat).toMatchObject({ ok: false, quiet: true });
		expect(await rows()).toHaveLength(10);
		// A transient error does not clear the flag.
		remote.failWith = new AbsenceIoError("http", "absence.io answered 500");
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		remote.failWith = null;
		expect(
			present(await absenceIoService.status(ctx), "status").needsConfirm,
		).toBe(true);

		const confirmed = await absenceIoService.syncNow(ctx, {
			now: NOW,
			confirm: true,
		});
		expect(confirmed.ok && confirmed.counts.removed).toBe(10);
		expect(await rows()).toHaveLength(0);
		expect(
			present(await absenceIoService.status(ctx), "status").needsConfirm,
		).toBe(false);
	});

	test("a small removal goes through without a confirmation", async () => {
		remote.absences = [absence("a1", "ref-admin", TWO_WEEKS)];
		await pass();
		remote.absences = [absence("a1", "ref-admin", TWO_WEEKS.slice(0, 6))];
		const result = await pass();
		expect(result.counts.removed).toBe(4);
		expect(await rows()).toHaveLength(6);
	});

	test("a replaced manual day is counted in the audit row and told", async () => {
		await db.insert(timeEntry).values({
			organizationId: ORG,
			userId: ADMIN,
			date: "2026-06-03",
			taskId: vacationId,
			durationSeconds: 14400,
		});
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		const events = await db
			.select()
			.from(auditEvent)
			.where(eq(auditEvent.kind, "absence_io.synced"));
		expect(events.at(-1)?.details).toMatchObject({ added: 1, replaced: 1 });
	});

	test("a stale plan counts, audits and tells nothing", async () => {
		const audits = async () =>
			(
				await db
					.select()
					.from(auditEvent)
					.where(eq(auditEvent.kind, "absence_io.synced"))
			).length;
		const before = await audits();
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		// A rival pass books the same day between the read and the write.
		remote.beforeCommit = async () => {
			await db.insert(timeEntry).values({
				organizationId: ORG,
				userId: ADMIN,
				date: "2026-06-03",
				taskId: vacationId,
				description: "Booked in absence.io",
				durationSeconds: 28800,
				absenceIoId: "a1",
			});
		};
		const result = await pass();
		expect(result.counts.added).toBe(0);
		expect(await rows()).toHaveLength(1);
		expect(await audits()).toBe(before);
	});

	test("users with no holiday set leave the old cache alone", async () => {
		await pass();
		const first = await absenceIoService.cachedHolidays(ctx);
		setAbsenceSourceForTests({
			...fake,
			listUsers: async () => [
				{ _id: "ref-admin", email: "person-admin@example.com", holidayIds: [] },
			],
			listHolidays: async () => [],
		});
		await pass();
		setAbsenceSourceForTests(fake);
		expect(await absenceIoService.cachedHolidays(ctx)).toEqual(first);
		expect(first.holidays).toHaveLength(1);
	});

	test("two passes at once leave one row per day", async () => {
		remote.absences = [absence("a1", "ref-admin", TWO_WEEKS.slice(0, 3))];
		const [first, second] = await Promise.all([
			absenceIoService.syncOrganization(ctx, { now: NOW }),
			absenceIoService.syncOrganization(ctx, { now: NOW }),
		]);
		expect([first.ok, second.ok]).toEqual([true, true]);
		expect(await rows()).toHaveLength(3);
	});

	// The job stops waiting for a slow pass, which can then write after a later one.
	test("the next pass corrects what a late pass wrote from old data", async () => {
		remote.absences = [absence("a1", "ref-admin", TWO_WEEKS.slice(0, 3))];
		const read = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		remote.beforeCommit = async () => {
			remote.beforeCommit = null;
			read.resolve();
			await release.promise;
		};
		const late = absenceIoService.syncOrganization(ctx, { now: NOW });
		await read.promise;
		remote.absences = [];
		await absenceIoService.syncOrganization(ctx, { now: NOW });
		release.resolve();
		await late;
		expect(await rows()).toHaveLength(3);

		await absenceIoService.syncOrganization(ctx, { now: NOW });
		expect(await rows()).toHaveLength(0);
	});
});

describe("the preview", () => {
	test("writes nothing and compares the history", async () => {
		await absenceIoService.updateSettings(ctx, { syncStart: "2026-06-01" });
		await db.insert(timeEntry).values({
			organizationId: ORG,
			userId: ADMIN,
			date: "2026-04-14",
			taskId: vacationId,
			durationSeconds: 28800,
		});
		remote.absences = [
			absence("old", "ref-admin", ["2026-04-14", "2026-04-15"]),
			absence("new", "ref-admin", ["2026-06-03"]),
		];
		const before = present(await absenceIoService.status(ctx), "status");
		const result = await pass({ dryRun: true });
		expect(result.counts.added).toBe(1);
		expect(result.history).toEqual([
			{ userId: ADMIN, month: "2026-04", absenceIoDays: 2, farmerDays: 1 },
		]);
		expect(await rows()).toHaveLength(1);
		const after = present(await absenceIoService.status(ctx), "status");
		expect(after.lastRunAt).toEqual(before.lastRunAt);
	});
});

describe("the connection", () => {
	test("never returns the key and keeps only a hint", async () => {
		const status = present(await absenceIoService.status(ctx), "status");
		expect(JSON.stringify(status)).not.toContain("super-secret-key");
		expect(status.keyHint).toBe("...-key");
		const stored = present(
			await db.query.absenceIoConnection.findFirst({
				where: eq(absenceIoConnection.organizationId, ORG),
			}),
			"connection",
		);
		expect(stored.apiKey).not.toContain("super-secret-key");
	});

	test("refuses a person who is not an admin", async () => {
		await expect(
			absenceIoService.status({ organizationId: ORG, userId: PART }),
		).rejects.toBeInstanceOf(AccessError);
	});

	test("refuses a task that is not an absence task", async () => {
		await expect(
			absenceIoService.updateReasonMap(ctx, {
				reasons: [{ reasonId: "r-vac", taskId: devId, note: "" }],
			}),
		).rejects.toThrow("absence task");
	});

	test("a bad key is refused and nothing is stored over the old one", async () => {
		const old = present(await absenceIoService.status(ctx), "status").keyHint;
		setAbsenceSourceForTests({
			...fake,
			listReasons: async () => {
				throw new AbsenceIoError("auth", "absence.io refused the API key");
			},
		});
		await expect(
			absenceIoService.connect(ctx, { keyId: "x", key: "wrong-key-0000" }),
		).rejects.toThrow("refused");
		setAbsenceSourceForTests(fake);
		expect(present(await absenceIoService.status(ctx), "status").keyHint).toBe(
			old,
		);
	});

	test("disconnect keeps the synced rows as ordinary rows", async () => {
		remote.absences = [absence("a1", "ref-admin", ["2026-06-03"])];
		await pass();
		await absenceIoService.disconnect(ctx);
		expect(await absenceIoService.status(ctx)).toBeNull();
		const kept = await rows();
		expect(kept).toHaveLength(1);
		expect(kept[0]?.absenceIoId).toBeNull();
		expect((await absenceIoService.policy(ctx)).connected).toBe(false);
	});
});
