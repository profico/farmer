// The Tracking rule (PRD 6.2, revised Sept 2026): every figure below is the
// month's hour fund prorated by the Monday-to-Friday days elapsed, against a
// person's work PLUS time-off. "Elapsed" counts only working days strictly
// BEFORE the pinned clock's day — today's own day is still in progress.
// April 2026 has 22 working days; the clock is pinned to Thursday the 16th,
// whose 11 working days before it (through Wednesday the 15th) are exactly
// half the month, so the target so far is exactly half the fund.

import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setSystemTime,
	test,
} from "bun:test";

import { eq } from "drizzle-orm";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import {
	client,
	project,
	projectMember,
	task,
	timeEntry,
} from "../db/schema/domain";
import { memberProfile, memberTypeHistory } from "../db/schema/people";
import { monthlyHourFund, orgSettings } from "../db/schema/settings";
import { at, createTestDb, present, type TestDb } from "../test/harness";
import { accessService } from "./access.service";
import { findTool } from "./assistant-tools";
import { complianceService } from "./compliance.service";
import { membersService } from "./members.service";
import { orgSettingsService } from "./org-settings.service";
import type { Ctx } from "./types";

const H = 3600;
const ORG = "comp-org";

const ADMIN = "u-comp-admin";
/** Logs plenty, every day. Never flagged. */
const DILIGENT = "u-comp-diligent";
/** Logs nothing at all. */
const SILENT = "u-comp-silent";
/** Logs only Vacation — the double-credit case. */
const ON_LEAVE = "u-comp-leave";
/** Overhead: the CEO, never nagged about a timesheet. */
const OVERHEAD = "u-comp-overhead";
/** Contractor with no expected-hours override: no fund, so no pace. */
const CONTRACTOR = "u-comp-contractor";
/** Left the company; cannot act on a nudge. */
const ARCHIVED = "u-comp-archived";

const EVERYONE = [
	ADMIN,
	DILIGENT,
	SILENT,
	ON_LEAVE,
	OVERHEAD,
	CONTRACTOR,
	ARCHIVED,
];

let harness: TestDb;
let devTaskId: string;
let vacationTaskId: string;
let projectId: string;

/** The clock every call below is made against. The org timezone is UTC, so this
 *  instant and the day key the service derives from it cannot disagree. */
const NOW = new Date("2026-04-16T12:00:00Z");
const AT = { now: NOW };
const today = "2026-04-16";
const monthStart = "2026-04-01";

const adminCtx = (): Ctx => ({ organizationId: ORG, userId: ADMIN });

const logEntry = async (
	userId: string,
	date: string,
	taskId: string,
	durationSeconds: number,
	withProject = true,
	overtime = false,
) => {
	await db.insert(timeEntry).values({
		organizationId: ORG,
		userId,
		projectId: withProject ? projectId : null,
		taskId,
		date,
		description: "seeded",
		durationSeconds,
		overtime,
	});
};

const setFund = async (fundSeconds: number) => {
	const { year, month } = {
		year: Number(today.slice(0, 4)),
		month: Number(today.slice(5, 7)),
	};
	await db
		.insert(monthlyHourFund)
		.values({ organizationId: ORG, year, month, fundSeconds })
		.onConflictDoUpdate({
			target: [
				monthlyHourFund.organizationId,
				monthlyHourFund.year,
				monthlyHourFund.month,
			],
			set: { fundSeconds },
		});
};

beforeAll(async () => {
	harness = await createTestDb();

	await db.insert(organization).values({
		id: ORG,
		name: "Compliance Org",
		slug: "comp-org",
		timezone: "UTC",
		// April 2026 has no US public holiday, so "working days elapsed" is just
		// the weekday count and nothing here turns on the holiday calendar.
		country: "US",
		createdAt: new Date(),
	});

	await db.insert(user).values(
		EVERYONE.map((id) => ({
			id,
			name: id.replace("u-comp-", ""),
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);

	await db.insert(member).values(
		EVERYONE.map((id) => ({
			id: `mc-${id}`,
			organizationId: ORG,
			userId: id,
			role: id === ADMIN ? "admin" : "member",
			createdAt: new Date("2020-01-01T00:00:00Z"),
		})),
	);

	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Acme" })
		.returning();
	if (!c) throw new Error("Failed to seed client");

	const [p] = await db
		.insert(project)
		.values({
			organizationId: ORG,
			clientId: c.id,
			name: "Delivery",
			type: "product_team" as const,
		})
		.returning();
	if (!p) throw new Error("Failed to seed project");
	projectId = p.id;

	await db.insert(projectMember).values(
		EVERYONE.map((id) => ({
			organizationId: ORG,
			projectId,
			userId: id,
			role: "member" as const,
			active: true,
		})),
	);

	// Vacation comes from the seed script, which the harness does not run.
	const [dev, vacation] = await db
		.insert(task)
		.values([
			{
				scope: "organization" as const,
				organizationId: ORG,
				name: "Development",
				systemKey: "development" as const,
			},
			{
				scope: "site" as const,
				name: "Vacation",
				isAbsence: true,
				systemKey: "vacation" as const,
			},
		])
		.returning();
	if (!dev || !vacation) throw new Error("Failed to seed tasks");
	devTaskId = dev.id;
	vacationTaskId = vacation.id;

	await db.insert(memberTypeHistory).values([
		{
			organizationId: ORG,
			userId: OVERHEAD,
			type: "employee_overhead" as const,
			effectiveFrom: "2020-01-01",
		},
		{
			organizationId: ORG,
			userId: CONTRACTOR,
			type: "contractor_hourly" as const,
			effectiveFrom: "2020-01-01",
		},
	]);

	await db.insert(memberProfile).values({
		organizationId: ORG,
		userId: ARCHIVED,
		archivedAt: new Date(),
	});
});

afterAll(async () => {
	await harness.close();
});

beforeEach(async () => {
	await db.delete(timeEntry).where(eq(timeEntry.organizationId, ORG));
	await db
		.delete(monthlyHourFund)
		.where(eq(monthlyHourFund.organizationId, ORG));
	await db.delete(orgSettings).where(eq(orgSettings.organizationId, ORG));
});

const APRIL = { year: 2026, month: 4 };
const track = (opts = AT) =>
	complianceService.tracking(adminCtx(), APRIL, opts);
const rowFor = async (userId: string) =>
	(await track()).rows.find((r) => r.userId === userId);
const setTolerance = (trackingTolerancePct: number) =>
	orgSettingsService.update(adminCtx(), { trackingTolerancePct });

describe("the cohort", () => {
	test("overhead and archived people are not listed; hourly people are, with no target", async () => {
		await setFund(160 * H);
		const report = await track();
		const ids = report.rows.map((r) => r.userId);
		expect(ids).not.toContain(OVERHEAD);
		expect(ids).not.toContain(ARCHIVED);
		expect(ids).toContain(CONTRACTOR);
		const contractor = await rowFor(CONTRACTOR);
		expect(contractor?.targetSeconds).toBeNull();
		expect(contractor?.status).toBeNull();
	});

	test("an hourly person WITH an explicit expected override gets a prorated target", async () => {
		await setFund(160 * H);
		await membersService.setType(adminCtx(), {
			userId: CONTRACTOR,
			type: "contractor_hourly",
			expectedSecondsOverride: 80 * H,
			effectiveFrom: monthStart,
		});
		try {
			const contractor = await rowFor(CONTRACTOR);
			expect(contractor?.targetSeconds).toBe(40 * H);
			expect(contractor?.status).toBe("behind");
		} finally {
			await membersService.setType(adminCtx(), {
				userId: CONTRACTOR,
				type: "contractor_hourly",
				expectedSecondsOverride: null,
				effectiveFrom: monthStart,
			});
		}
	});
});

describe("the target", () => {
	test("is the fund prorated by working days elapsed — 8h a day", async () => {
		await setFund(160 * H);
		const report = await track();
		expect(report.workingDaysInMonth).toBe(22);
		expect(report.workingDaysElapsed).toBe(11);
		expect(report.targetSeconds).toBe(80 * H);
		expect(report.complete).toBe(false);
		expect(report.asOf).toBe(today);
	});

	test("leaves public holidays out of the day count, so a working day stays 8h", async () => {
		// This org is in the US: Memorial Day, Monday 25 May 2026, is off. May
		// has 21 weekdays, 20 working days; before Wednesday the 27th (through
		// Tuesday the 26th), 18 weekdays and 17 working days. 160h over 20 days
		// is 8h a day → 136h.
		await db.insert(monthlyHourFund).values({
			organizationId: ORG,
			year: 2026,
			month: 5,
			fundSeconds: 160 * H,
		});
		const report = await complianceService.tracking(
			adminCtx(),
			{ year: 2026, month: 5 },
			{ now: new Date("2026-05-27T12:00:00Z") },
		);
		expect(report.workingDaysInMonth).toBe(20);
		expect(report.workingDaysElapsed).toBe(17);
		expect(report.targetSeconds).toBe(136 * H);
	});

	test("is the whole fund once the month is over", async () => {
		await setFund(160 * H);
		const report = await track({ now: new Date("2026-05-10T12:00:00Z") });
		expect(report.complete).toBe(true);
		expect(report.asOf).toBe("2026-04-30");
		expect(report.workingDaysElapsed).toBe(22);
		expect(report.targetSeconds).toBe(160 * H);
	});

	test("is zero before the month starts, and nobody is behind", async () => {
		await setFund(160 * H);
		const report = await track({ now: new Date("2026-03-20T12:00:00Z") });
		expect(report.workingDaysElapsed).toBe(0);
		expect(report.targetSeconds).toBe(0);
		expect(report.rows).toEqual([]);
	});

	test("with no fund there is no target and no verdict", async () => {
		await logEntry(DILIGENT, today, devTaskId, 8 * H);
		const report = await track();
		expect(report.fundSeconds).toBeNull();
		expect(report.targetSeconds).toBeNull();
		for (const row of report.rows) {
			expect(row.targetSeconds).toBeNull();
			expect(row.status).toBeNull();
		}
	});
});

describe("the verdict", () => {
	test("on track, slightly behind within the tolerance, behind beyond it", async () => {
		await setFund(160 * H);
		// Target so far: 80h. Tolerance 5% → slightly behind from 76h up.
		await logEntry(DILIGENT, today, devTaskId, 80 * H);
		await logEntry(ADMIN, today, devTaskId, 76 * H);
		await logEntry(ON_LEAVE, today, devTaskId, 75 * H);
		expect((await rowFor(DILIGENT))?.status).toBe("on_track");
		expect((await rowFor(ADMIN))?.status).toBe("slightly_behind");
		expect((await rowFor(ON_LEAVE))?.status).toBe("behind");
		expect((await rowFor(SILENT))?.status).toBe("behind");
	});

	test("time-off counts toward the total like work", async () => {
		await setFund(160 * H);
		await logEntry(ON_LEAVE, "2026-04-06", devTaskId, 40 * H);
		await logEntry(ON_LEAVE, "2026-04-13", vacationTaskId, 40 * H, false);
		const row = await rowFor(ON_LEAVE);
		expect(row?.workSeconds).toBe(40 * H);
		expect(row?.timeOffSeconds).toBe(40 * H);
		expect(row?.totalSeconds).toBe(80 * H);
		expect(row?.deltaSeconds).toBe(0);
		expect(row?.status).toBe("on_track");
	});

	test("the tolerance is the org's setting", async () => {
		await setFund(160 * H);
		await logEntry(DILIGENT, today, devTaskId, 60 * H);
		expect((await rowFor(DILIGENT))?.status).toBe("behind");
		await setTolerance(25);
		expect((await track()).tolerancePct).toBe(25);
		expect((await rowFor(DILIGENT))?.status).toBe("slightly_behind");
		await setTolerance(0);
		expect((await rowFor(DILIGENT))?.status).toBe("behind");
	});

	test("rows come back worst first, people without a target last", async () => {
		await setFund(160 * H);
		await logEntry(DILIGENT, today, devTaskId, 80 * H);
		await logEntry(ADMIN, today, devTaskId, 77 * H);
		await logEntry(ON_LEAVE, today, devTaskId, 10 * H);
		const ids = (await track()).rows.map((r) => r.userId);
		expect(ids.indexOf(SILENT)).toBeLessThan(ids.indexOf(ON_LEAVE));
		expect(ids.indexOf(ON_LEAVE)).toBeLessThan(ids.indexOf(ADMIN));
		expect(ids.indexOf(ADMIN)).toBeLessThan(ids.indexOf(DILIGENT));
		expect(ids.at(-1)).toBe(CONTRACTOR);
	});

	test("a full day logged on every earlier working day is on track before today's own day ends", async () => {
		// 176h over 22 working days is a clean 8h a day. Friday the 17th is the
		// month's 13th working day, so 12 working days (through Thursday the
		// 16th) are elapsed before it — even at 08:00, before anyone would have
		// logged a minute of Friday itself.
		await setFund(176 * H);
		const workingDaysBeforeFriday = [
			"2026-04-01",
			"2026-04-02",
			"2026-04-03",
			"2026-04-06",
			"2026-04-07",
			"2026-04-08",
			"2026-04-09",
			"2026-04-10",
			"2026-04-13",
			"2026-04-14",
			"2026-04-15",
			"2026-04-16",
		];
		for (const date of workingDaysBeforeFriday) {
			await logEntry(DILIGENT, date, devTaskId, 8 * H);
		}
		const report = await track({ now: new Date("2026-04-17T08:00:00Z") });
		expect(report.workingDaysElapsed).toBe(12);
		expect(report.targetSeconds).toBe(96 * H);
		const row = report.rows.find((r) => r.userId === DILIGENT);
		expect(row?.totalSeconds).toBe(96 * H);
		expect(row?.status).toBe("on_track");
	});
});

describe("authorization", () => {
	test("a plain member sees only themselves", async () => {
		await setFund(160 * H);
		const plain = (): Ctx => ({ organizationId: ORG, userId: SILENT });
		const report = await complianceService.tracking(plain(), APRIL, AT);
		expect(report.rows.map((r) => r.userId)).toEqual([SILENT]);
	});

	test("the reminder job's entry point answers without a caller", async () => {
		// It builds an org-only Ctx with an empty userId, which cannot satisfy any
		// access check — the whole reason it is a separately named export.
		await setFund(160 * H);
		const jobCtx: Ctx = { organizationId: ORG, userId: "" };
		const report = await complianceService.trackingForReminderJob(
			jobCtx,
			APRIL,
			AT,
		);
		expect(report.rows.map((r) => r.userId)).toContain(SILENT);
		expect(report.rows.map((r) => r.userId)).toContain(DILIGENT);
	});
});

// ── My targets ─────────────────────────────────────────────────────────────

describe("my targets", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });
	// Thursday 16 April 2026 (`AT`): three working days of its week and 11 of
	// the month's 22 are strictly before today.

	test("the week and the month, each with where you should be by today", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-13", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-14", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-15", devTaskId, 8 * H);
		// Time off booked for Friday shows in the week's total and its "to go"
		// line — it is hours the week has — but Friday is still ahead of today
		// (Thursday), so it does not count towards where they should be by
		// today, nor towards the verdict.
		await logEntry(DILIGENT, "2026-04-17", vacationTaskId, 8 * H, false);

		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		expect(mine.today).toBe(today);
		expect(mine.daySeconds).toBe(8 * H);
		expect(mine.week).toMatchObject({
			from: "2026-04-13",
			to: "2026-04-19",
			workingDays: 5,
			// Working days strictly before Thursday: Monday to Wednesday, 3 of
			// the week's 5 — matching the Tracking report's own elapsed count.
			workingDaysElapsed: 3,
			// Thursday is a working day, so it counts in the day count that
			// goes with the goal.
			workingDaysThroughToday: 4,
			targetSeconds: 40 * H,
			targetSoFarSeconds: 24 * H,
			workSeconds: 24 * H,
			timeOffSeconds: 8 * H,
			totalSeconds: 32 * H,
			// Through today: Monday to Wednesday's work, not Friday's
			// booked-ahead vacation.
			totalSoFarSeconds: 24 * H,
			status: "on_track",
		});
		expect(mine.month).toMatchObject({
			from: "2026-04-01",
			to: "2026-04-30",
			workingDays: 22,
			workingDaysElapsed: 11,
			workingDaysThroughToday: 12,
			targetSeconds: 176 * H,
			targetSoFarSeconds: 88 * H,
			totalSeconds: 32 * H,
			// The Tracking row's own total: work through today, Friday's
			// booked-ahead vacation excluded.
			totalSoFarSeconds: 24 * H,
			status: "behind",
		});
	});

	test("booked-ahead time off does not flatter the verdict", async () => {
		await setFund(176 * H);
		// Behind through today: 2h logged against a week whose first two working
		// days (Monday, Tuesday) are worth 16h.
		await logEntry(DILIGENT, "2026-04-13", devTaskId, 2 * H);
		// A full week of vacation booked for next week — still within April, so
		// it inflates the month's whole-period total, but every day of it is
		// after today.
		await logEntry(DILIGENT, "2026-04-20", vacationTaskId, 8 * H, false);
		await logEntry(DILIGENT, "2026-04-21", vacationTaskId, 8 * H, false);
		await logEntry(DILIGENT, "2026-04-22", vacationTaskId, 8 * H, false);
		await logEntry(DILIGENT, "2026-04-23", vacationTaskId, 8 * H, false);
		await logEntry(DILIGENT, "2026-04-24", vacationTaskId, 8 * H, false);

		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		// The whole-period totals do carry the booked-ahead week — the top
		// figure and "to go" line are allowed to count it.
		expect(mine.week.totalSeconds).toBe(2 * H);
		expect(mine.month.totalSeconds).toBe(42 * H);
		// But the verdict and the gap are read through today only, so booking a
		// week off next week cannot turn "behind" into "on track".
		expect(mine.week.totalSoFarSeconds).toBe(2 * H);
		expect(mine.week.status).toBe("behind");
		expect(mine.month.totalSoFarSeconds).toBe(2 * H);
		expect(mine.month.status).toBe("behind");
	});

	test("overtime is shown apart and still counts in the total", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-16", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-16", devTaskId, 2 * H, true, true);

		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		expect(mine.week.overtimeSoFarSeconds).toBe(2 * H);
		expect(mine.week.totalSoFarSeconds).toBe(10 * H);
		expect(mine.month.overtimeSoFarSeconds).toBe(2 * H);
		expect(mine.month.totalSoFarSeconds).toBe(10 * H);
	});

	test("without a fund the month has no target but the week still has its 8h days", async () => {
		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		expect(mine.daySeconds).toBe(8 * H);
		expect(mine.week.targetSeconds).toBe(40 * H);
		// Monday to Wednesday, the working days strictly before Thursday.
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
		expect(mine.month.targetSeconds).toBeNull();
		expect(mine.month.targetSoFarSeconds).toBeNull();
		expect(mine.month.status).toBeNull();
	});

	test("an hourly person without an override has hours and no target, in either period", async () => {
		await setFund(176 * H);
		await logEntry(CONTRACTOR, "2026-04-14", devTaskId, 5 * H);
		const mine = await complianceService.myTargets(ctxOf(CONTRACTOR), AT);
		expect(mine.week.totalSeconds).toBe(5 * H);
		expect(mine.week.targetSeconds).toBeNull();
		expect(mine.week.targetSoFarSeconds).toBeNull();
		expect(mine.week.status).toBeNull();
		expect(mine.month.targetSeconds).toBeNull();
		expect(mine.month.status).toBeNull();
	});

	test("a day's worth follows the fund: an unofficial fund makes a shorter day", async () => {
		await setFund(154 * H);
		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		expect(mine.daySeconds).toBe(7 * H);
		expect(mine.week.targetSeconds).toBe(35 * H);
	});
});

// ── the running target ─────────────────────────────────────────────────────
//
// "Where you should be by today" is the working days strictly BEFORE today,
// times a day's worth. On a Thursday that is Monday to Wednesday: 24h, not 32h.
// This is the verdict's target, not the goal the screens show (that adds
// today's own working day, see `targetThroughTodaySeconds`). These tests pin the
// count at the edges where a wrong day key would move it by a day: the org
// timezone, the first day of the week, and month, year and DST boundaries.
describe("the running target", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });
	const mineAt = (iso: string) =>
		complianceService.myTargets(ctxOf(DILIGENT), { now: new Date(iso) });
	const setOrg = (values: { timezone?: string; weekStartsOn?: number }) =>
		db.update(organization).set(values).where(eq(organization.id, ORG));

	afterEach(async () => {
		await setOrg({ timezone: "UTC", weekStartsOn: 1 });
	});

	test("every weekday adds one day to the target so far", async () => {
		const expected = [
			["2026-04-13", 0],
			["2026-04-14", 8],
			["2026-04-15", 16],
			["2026-04-16", 24],
			["2026-04-17", 32],
			// A finished weekend counts the whole working week.
			["2026-04-18", 40],
			["2026-04-19", 40],
		] as const;
		for (const [day, hours] of expected) {
			const mine = await mineAt(`${day}T12:00:00Z`);
			expect(mine.week.targetSoFarSeconds).toBe(hours * H);
		}
	});

	test("Monday has nothing due yet and nothing logged is not behind", async () => {
		const mine = await mineAt("2026-04-13T12:00:00Z");
		expect(mine.week.workingDaysElapsed).toBe(0);
		expect(mine.week.targetSoFarSeconds).toBe(0);
		expect(mine.week.totalSoFarSeconds).toBe(0);
		expect(mine.week.status).toBe("on_track");
	});

	test("hours logged today count in the total but not in the target", async () => {
		await logEntry(DILIGENT, "2026-04-16", devTaskId, 3 * H);
		const mine = await mineAt("2026-04-16T12:00:00Z");
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
		expect(mine.week.totalSoFarSeconds).toBe(3 * H);
	});

	test("the org timezone decides which day is today (Europe/Zagreb)", async () => {
		await setOrg({ timezone: "Europe/Zagreb" });
		// 23:30 UTC on Wednesday is 01:30 on Thursday in Zagreb (UTC+2).
		const ahead = await mineAt("2026-04-15T23:30:00Z");
		expect(ahead.today).toBe("2026-04-16");
		expect(ahead.week.targetSoFarSeconds).toBe(24 * H);
		// 22:30 UTC on Wednesday is still Thursday 00:30 there; 21:30 UTC is not.
		const behind = await mineAt("2026-04-15T21:30:00Z");
		expect(behind.today).toBe("2026-04-15");
		expect(behind.week.targetSoFarSeconds).toBe(16 * H);
	});

	test("a zone behind UTC is still on the previous day (America/Los_Angeles)", async () => {
		await setOrg({ timezone: "America/Los_Angeles" });
		// 03:00 UTC on Thursday is 20:00 on Wednesday in Los Angeles (UTC-7).
		const mine = await mineAt("2026-04-16T03:00:00Z");
		expect(mine.today).toBe("2026-04-15");
		expect(mine.week.targetSoFarSeconds).toBe(16 * H);
	});

	test("Sunday in a zone behind UTC is still the end of the week before", async () => {
		await setOrg({ timezone: "America/Los_Angeles" });
		// Monday 02:00 UTC is Sunday 19:00 in Los Angeles: the Monday-to-Sunday
		// week that just ended, with all five working days elapsed.
		const mine = await mineAt("2026-04-20T02:00:00Z");
		expect(mine.today).toBe("2026-04-19");
		expect(mine.week.from).toBe("2026-04-13");
		expect(mine.week.targetSoFarSeconds).toBe(40 * H);
	});

	test("a week that starts on Sunday has the same working days", async () => {
		await setOrg({ weekStartsOn: 0 });
		const mine = await mineAt("2026-04-16T12:00:00Z");
		expect(mine.week.from).toBe("2026-04-12");
		expect(mine.week.to).toBe("2026-04-18");
		expect(mine.week.workingDays).toBe(5);
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
	});

	test("on a Sunday, a Sunday-start week has just begun with nothing due", async () => {
		await setOrg({ weekStartsOn: 0 });
		const mine = await mineAt("2026-04-19T12:00:00Z");
		expect(mine.week.from).toBe("2026-04-19");
		expect(mine.week.workingDays).toBe(5);
		expect(mine.week.workingDaysElapsed).toBe(0);
		expect(mine.week.targetSoFarSeconds).toBe(0);
	});

	test("a week across a month boundary counts days of both months", async () => {
		// Thursday 2 April 2026: the week began on Monday 30 March.
		await logEntry(DILIGENT, "2026-03-30", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-01", devTaskId, 8 * H);
		const mine = await mineAt("2026-04-02T12:00:00Z");
		expect(mine.week.from).toBe("2026-03-30");
		expect(mine.week.workingDaysElapsed).toBe(3);
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
		expect(mine.week.totalSoFarSeconds).toBe(16 * H);
		// The month has only its own day: Wednesday 1 April.
		expect(mine.month.from).toBe("2026-04-01");
		expect(mine.month.totalSoFarSeconds).toBe(8 * H);
	});

	test("the first of the month has no month days elapsed", async () => {
		const mine = await mineAt("2026-04-01T12:00:00Z");
		expect(mine.month.workingDaysElapsed).toBe(0);
		expect(mine.week.workingDaysElapsed).toBe(2);
	});

	test("a week across New Year skips the holiday (US, 1 January)", async () => {
		// Thursday 1 January 2026 is a US public holiday: Monday to Wednesday of
		// the week of 29 December are the three days before it.
		const mine = await mineAt("2026-01-01T12:00:00Z");
		expect(mine.week.from).toBe("2025-12-29");
		expect(mine.week.to).toBe("2026-01-04");
		expect(mine.week.workingDays).toBe(4);
		expect(mine.week.workingDaysElapsed).toBe(3);
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
		expect(mine.week.targetSeconds).toBe(32 * H);
	});

	test("the day after a holiday does not count the holiday", async () => {
		const mine = await mineAt("2026-01-02T12:00:00Z");
		expect(mine.week.workingDaysElapsed).toBe(3);
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
	});

	test("the DST change in Europe/Zagreb does not move a day (29 March 2026)", async () => {
		await setOrg({ timezone: "Europe/Zagreb" });
		// 00:30 on the Sunday the clocks go forward, before the change at 01:00 UTC.
		const before = await mineAt("2026-03-28T23:30:00Z");
		expect(before.today).toBe("2026-03-29");
		expect(before.week.from).toBe("2026-03-23");
		expect(before.week.targetSoFarSeconds).toBe(40 * H);
		// Monday morning after the change.
		const after = await mineAt("2026-03-30T06:00:00Z");
		expect(after.today).toBe("2026-03-30");
		expect(after.week.workingDaysElapsed).toBe(0);
	});

	test("the DST change in Los Angeles does not move a day (8 March 2026)", async () => {
		await setOrg({ timezone: "America/Los_Angeles" });
		// 23:30 on Sunday 8 March, after the clocks went forward (UTC-7).
		const mine = await mineAt("2026-03-09T06:30:00Z");
		expect(mine.today).toBe("2026-03-08");
		expect(mine.week.from).toBe("2026-03-02");
		expect(mine.week.targetSoFarSeconds).toBe(40 * H);
	});
});

// ── the assistant reads the same rule ───────────────────────────────────────
//
// Asked "am I behind", the assistant used to add up a month of hours and judge
// it against 8 hours a day. That is right only for a full-time person in a
// month with no public holiday and no day off, and it is wrong in the exact
// cases the rule exists for. These two tools hand it the rule's own numbers.
describe("the tools that carry the rule to the assistant", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });

	test("no target comes back as null, never as zero hours", async () => {
		// A contractor has no target at all. Reported as 0 it reads as a target
		// they have missed by everything they did not log, which is the one
		// answer worse than no answer.
		await setFund(176 * H);
		const result = await findTool("my_targets")?.run(ctxOf(CONTRACTOR), {});
		// SAFETY: the projection is fixed in assistant-tools.ts, and every
		// expectation below fails loudly if its shape ever changed.
		const mine = result as {
			fullDayHours: number;
			month: { targetHours: number | null; status: string | null };
		};
		expect(mine.month.targetHours).toBeNull();
		expect(mine.month.status).toBeNull();
		// The yardstick still comes back, so the model can say what a full day is
		// worth even for somebody the rule does not measure.
		expect(mine.fullDayHours).toBe(8);
	});

	test("hours, not seconds, and the same figures the screens read", async () => {
		await setFund(176 * H);
		const result = await findTool("tracking_report")?.run(adminCtx(), APRIL);
		// SAFETY: as above — the projection is this file's own, and the
		// expectations name every field they read.
		const report = result as {
			workingDaysInMonth: number;
			rows: {
				userId: string;
				targetSoFarHours: number | null;
				monthTargetHours: number | null;
				deltaHours: number | null;
				status: string | null;
			}[];
		};
		const truth = await complianceService.tracking(adminCtx(), APRIL, AT);
		expect(report.workingDaysInMonth).toBe(truth.workingDaysInMonth);

		const contractor = report.rows.find((row) => row.userId === CONTRACTOR);
		expect(contractor?.monthTargetHours).toBeNull();
		expect(contractor?.deltaHours).toBeNull();
		expect(contractor?.status).toBeNull();

		const diligent = report.rows.find((row) => row.userId === DILIGENT);
		expect(diligent?.monthTargetHours).toBe(176);
	});

	test("my_targets on a Monday carries the goal through today, not only the verdict's 0", async () => {
		// Issue #105 on the assistant path. On the first working day of a week
		// the target so far is 0, and a model that read only that figure told
		// the person that they owed nothing.
		await setFund(176 * H);
		setSystemTime(new Date("2026-04-13T09:00:00Z"));
		let result: unknown;
		try {
			result = await findTool("my_targets")?.run(ctxOf(DILIGENT), {});
		} finally {
			setSystemTime();
		}
		// SAFETY: the projection is fixed in assistant-tools.ts, and the
		// expectations name every field they read.
		const mine = result as {
			week: {
				workingDaysThroughToday: number;
				targetSoFarHours: number | null;
				targetThroughTodayHours: number | null;
			};
		};
		expect(mine.week.targetSoFarHours).toBe(0);
		expect(mine.week.targetThroughTodayHours).toBe(8);
		expect(mine.week.workingDaysThroughToday).toBe(1);
	});

	test("the report goes to the people who act on it, my_targets to everyone", async () => {
		// `available` decides what the model is TOLD it can do, not what it may
		// do. A Member gets their own targets; the team report is a lead's
		// question, and their own row is already in my_targets.
		const access = await accessService.resolve(ctxOf(DILIGENT));
		const adminAccess = await accessService.resolve(adminCtx());
		expect(findTool("my_targets")?.available?.(access)).toBe(true);
		expect(findTool("tracking_report")?.available?.(access)).toBe(false);
		expect(findTool("tracking_report")?.available?.(adminAccess)).toBe(true);
	});
});

// ── the goal through today (issue #105) ────────────────────────────────────
//
// The tile said "ahead of today's X". On the first working day of a week X was
// 0, because the verdict counts only the days strictly BEFORE today. The goal
// the person reads must include today's own working day. The verdict
// (`targetSoFarSeconds`, `status`) stays as Tracking and the reminders have it.
describe("the goal through today", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });
	const mineAt = (iso: string, userId = DILIGENT) =>
		complianceService.myTargets(ctxOf(userId), { now: new Date(iso) });
	const setOrg = (values: { timezone?: string; weekStartsOn?: number }) =>
		db.update(organization).set(values).where(eq(organization.id, ORG));
	/** A fund of 8h for each working day of the month, holidays out. */
	const fundForMonth = async (year: number, month: number) => {
		const days = (
			await complianceService.tracking(
				adminCtx(),
				{ year, month },
				{ now: new Date(Date.UTC(year, month - 1, 15)) },
			)
		).workingDaysInMonth;
		await db
			.insert(monthlyHourFund)
			.values({
				organizationId: ORG,
				year,
				month,
				fundSeconds: days * 8 * H,
			})
			.onConflictDoNothing();
		return days;
	};

	afterEach(async () => {
		await setOrg({ timezone: "UTC", weekStartsOn: 1 });
	});

	test("Monday: the goal is one day, the verdict has nothing due yet", async () => {
		const mine = await mineAt("2026-04-13T09:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(8 * H);
		expect(mine.week.targetSoFarSeconds).toBe(0);
		expect(mine.week.status).toBe("on_track");
	});

	test("the goal grows by one day each weekday and stops at the weekend", async () => {
		const expected = [
			["2026-04-13", 8],
			["2026-04-14", 16],
			["2026-04-15", 24],
			["2026-04-16", 32],
			["2026-04-17", 40],
			["2026-04-18", 40],
			["2026-04-19", 40],
		] as const;
		for (const [day, hours] of expected) {
			const mine = await mineAt(`${day}T12:00:00Z`);
			expect(mine.week.targetThroughTodaySeconds).toBe(hours * H);
		}
	});

	test("Thursday is four days, the case in issue #92", async () => {
		const mine = await mineAt("2026-04-16T12:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(32 * H);
		expect(mine.week.targetSoFarSeconds).toBe(24 * H);
	});

	test("a week that starts on Sunday gives nothing for the Sunday", async () => {
		await setOrg({ weekStartsOn: 0 });
		const sunday = await mineAt("2026-04-19T12:00:00Z");
		expect(sunday.week.from).toBe("2026-04-19");
		expect(sunday.week.targetThroughTodaySeconds).toBe(0);
		const monday = await mineAt("2026-04-20T12:00:00Z");
		expect(monday.week.from).toBe("2026-04-19");
		expect(monday.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("a public holiday Monday has no goal, the Tuesday has one day", async () => {
		// Memorial Day, Monday 25 May 2026.
		const monday = await mineAt("2026-05-25T12:00:00Z");
		expect(monday.week.workingDays).toBe(4);
		expect(monday.week.targetThroughTodaySeconds).toBe(0);
		const tuesday = await mineAt("2026-05-26T12:00:00Z");
		expect(tuesday.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("a Saturday goal is the five weekdays and nothing more", async () => {
		const mine = await mineAt("2026-04-18T12:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(40 * H);
		expect(mine.week.targetThroughTodaySeconds).toBe(mine.week.targetSeconds);
	});

	test("the goal never passes the whole target of the period", async () => {
		for (const day of ["13", "14", "15", "16", "17", "18", "19"]) {
			const mine = await mineAt(`2026-04-${day}T12:00:00Z`);
			expect(mine.week.targetThroughTodaySeconds ?? 0).toBeLessThanOrEqual(
				mine.week.targetSeconds ?? 0,
			);
		}
	});

	test("the month goal counts today: 12 of 22 days on the 16th", async () => {
		await setFund(176 * H);
		const mine = await mineAt("2026-04-16T12:00:00Z");
		expect(mine.month.targetThroughTodaySeconds).toBe(96 * H);
		expect(mine.month.targetSoFarSeconds).toBe(88 * H);
	});

	test("the first working day of a month (Thursday 1 October 2026)", async () => {
		await fundForMonth(2026, 10);
		const mine = await mineAt("2026-10-01T09:00:00Z");
		expect(mine.month.targetSoFarSeconds).toBe(0);
		expect(mine.month.targetThroughTodaySeconds).toBe(8 * H);
		// The week began on Monday 28 September: four days through Thursday.
		expect(mine.week.targetThroughTodaySeconds).toBe(32 * H);
	});

	test("a month that starts on a Sunday: no goal until Monday 2 November", async () => {
		await fundForMonth(2026, 11);
		const sunday = await mineAt("2026-11-01T12:00:00Z");
		expect(sunday.month.targetThroughTodaySeconds).toBe(0);
		const monday = await mineAt("2026-11-02T12:00:00Z");
		expect(monday.month.targetThroughTodaySeconds).toBe(8 * H);
		expect(monday.week.from).toBe("2026-11-02");
		expect(monday.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("the last day of a month has the whole fund as its goal", async () => {
		await setFund(176 * H);
		const mine = await mineAt("2026-04-30T12:00:00Z");
		expect(mine.month.targetThroughTodaySeconds).toBe(176 * H);
	});

	test("a week over a year boundary counts the days of both years", async () => {
		await fundForMonth(2026, 12);
		await fundForMonth(2027, 1);
		// Thursday 31 December: Monday to Thursday of 28 December - 3 January.
		const thursday = await mineAt("2026-12-31T12:00:00Z");
		expect(thursday.week.from).toBe("2026-12-28");
		expect(thursday.week.targetThroughTodaySeconds).toBe(32 * H);
		// Friday 1 January is a holiday, so the week has no new day.
		const friday = await mineAt("2027-01-01T12:00:00Z");
		expect(friday.week.targetThroughTodaySeconds).toBe(32 * H);
		expect(friday.month.targetThroughTodaySeconds).toBe(0);
		// Monday 4 January is the first working day of January.
		const monday = await mineAt("2027-01-04T12:00:00Z");
		expect(monday.week.targetThroughTodaySeconds).toBe(8 * H);
		expect(monday.month.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("Europe/Zagreb: Sunday 23:30 UTC is already Monday", async () => {
		await setOrg({ timezone: "Europe/Zagreb" });
		const mine = await mineAt("2026-04-12T23:30:00Z");
		expect(mine.today).toBe("2026-04-13");
		expect(mine.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("America/New_York: Monday 03:00 UTC is still Sunday", async () => {
		await setOrg({ timezone: "America/New_York" });
		const mine = await mineAt("2026-04-13T03:00:00Z");
		expect(mine.today).toBe("2026-04-12");
		expect(mine.week.from).toBe("2026-04-06");
		expect(mine.week.targetThroughTodaySeconds).toBe(40 * H);
	});

	test("UTC: one second before and after midnight", async () => {
		const before = await mineAt("2026-04-12T23:59:59Z");
		expect(before.week.targetThroughTodaySeconds).toBe(40 * H);
		const after = await mineAt("2026-04-13T00:00:00Z");
		expect(after.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("DST: the clock change on Sunday 25 October 2026 does not move the day", async () => {
		await setOrg({ timezone: "Europe/Zagreb" });
		// 22:30 UTC is 23:30 in Zagreb, still Sunday.
		const sunday = await mineAt("2026-10-25T22:30:00Z");
		expect(sunday.today).toBe("2026-10-25");
		expect(sunday.week.targetThroughTodaySeconds).toBe(40 * H);
		// 23:30 UTC is 00:30 Monday.
		const monday = await mineAt("2026-10-25T23:30:00Z");
		expect(monday.today).toBe("2026-10-26");
		expect(monday.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("DST: the clock change on Sunday 29 March 2026 does not move the day", async () => {
		await setOrg({ timezone: "Europe/Zagreb" });
		const monday = await mineAt("2026-03-29T22:30:00Z");
		expect(monday.today).toBe("2026-03-30");
		expect(monday.week.targetThroughTodaySeconds).toBe(8 * H);
	});

	test("without a fund the week still has 8h days and the month has no goal", async () => {
		const mine = await mineAt("2026-04-13T09:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(8 * H);
		expect(mine.month.targetThroughTodaySeconds).toBeNull();
	});

	test("an unofficial fund gives a shorter day", async () => {
		await setFund(154 * H);
		const mine = await mineAt("2026-04-16T12:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(28 * H);
	});

	test("an hourly person without an override has no goal", async () => {
		await setFund(176 * H);
		const mine = await mineAt("2026-04-13T09:00:00Z", CONTRACTOR);
		expect(mine.week.targetThroughTodaySeconds).toBeNull();
		expect(mine.month.targetThroughTodaySeconds).toBeNull();
	});

	test("logged hours do not change the goal", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-13", devTaskId, 5 * H);
		const mine = await mineAt("2026-04-13T12:00:00Z");
		expect(mine.week.targetThroughTodaySeconds).toBe(8 * H);
		expect(mine.week.totalSoFarSeconds).toBe(5 * H);
	});
});

describe("my days", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });

	test("logs work plus time off, and the due curve ends on the month's fund", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-01", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-03", vacationTaskId, 8 * H, false);
		const { days } = await complianceService.myDays(ctxOf(DILIGENT), AT);
		const first = present(
			days.find((d) => d.date === "2026-04-01"),
			"1 April",
		);
		expect(first.loggedSeconds).toBe(8 * H);
		expect(first.monthDueSeconds).toBe(8 * H);
		const off = present(
			days.find((d) => d.date === "2026-04-03"),
			"3 April",
		);
		expect(off.loggedSeconds).toBe(8 * H);
		// 4 April is a Saturday: the curve is flat over it.
		const sat = present(
			days.find((d) => d.date === "2026-04-04"),
			"4 April",
		);
		expect(sat.workingDay).toBe(false);
		expect(sat.monthDueSeconds).toBe(off.monthDueSeconds);
		expect(days.at(-1)?.monthDueSeconds).toBe(176 * H);
	});

	test("myTargetsWithDays is myTargets plus the same days", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-01", devTaskId, 8 * H);
		const ctx = ctxOf(DILIGENT);
		const both = await complianceService.myTargetsWithDays(ctx, AT);
		const { dayRows, firstDay: _, daySecondsByMonth: _m, ...targets } = both;
		expect(targets).toEqual(await complianceService.myTargets(ctx, AT));
		expect(dayRows).toEqual((await complianceService.myDays(ctx, AT)).days);
	});

	test("no fund, no due curve", async () => {
		const { days } = await complianceService.myDays(ctxOf(CONTRACTOR), AT);
		expect(days.every((d) => d.monthDueSeconds === null)).toBe(true);
	});
});

describe("a person who starts in the month", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });
	const setStart = (startDate: string) =>
		db.insert(memberProfile).values({
			organizationId: ORG,
			userId: DILIGENT,
			startDate,
		});
	const setJoined = (day: string) =>
		db
			.update(member)
			.set({ createdAt: new Date(`${day}T09:00:00Z`) })
			.where(eq(member.id, `mc-${DILIGENT}`));

	beforeEach(async () => {
		// 22 working days of 8 h.
		await setFund(176 * H);
	});
	afterEach(async () => {
		await db.delete(memberProfile).where(eq(memberProfile.userId, DILIGENT));
		await setJoined("2020-01-01");
	});

	test("owes the days from the start date", async () => {
		await setStart("2026-04-14");
		await logEntry(DILIGENT, "2026-04-14", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-15", devTaskId, 8 * H);
		// 14 and 15 April are done. 13 working days are left from the 14th.
		expect(await rowFor(DILIGENT)).toMatchObject({
			owedFrom: "2026-04-14",
			targetSeconds: 16 * H,
			monthTargetSeconds: 104 * H,
			status: "on_track",
		});
		expect((await rowFor(SILENT))?.targetSeconds).toBe(88 * H);
	});

	test("the start date wins over the join day, which counts without one", async () => {
		await setJoined("2026-04-15");
		expect(await rowFor(DILIGENT)).toMatchObject({
			owedFrom: "2026-04-15",
			targetSeconds: 8 * H,
		});
		await setStart("2026-03-02");
		expect(await rowFor(DILIGENT)).toMatchObject({
			owedFrom: null,
			targetSeconds: 88 * H,
			monthTargetSeconds: 176 * H,
		});
	});

	test("a month before the person started has no target", async () => {
		await setStart("2026-05-04");
		await logEntry(DILIGENT, "2026-04-14", devTaskId, 8 * H);
		expect(await rowFor(DILIGENT)).toMatchObject({
			targetSeconds: null,
			monthTargetSeconds: null,
			status: null,
		});
	});

	test("time before the join day moves the first day to it", async () => {
		await setJoined("2026-05-04");
		expect((await rowFor(DILIGENT))?.targetSeconds).toBeNull();
		await logEntry(DILIGENT, "2026-04-14", devTaskId, 8 * H);
		expect(await rowFor(DILIGENT)).toMatchObject({
			owedFrom: "2026-04-14",
			targetSeconds: 16 * H,
			status: "behind",
		});
		// Time in March: they worked all of April.
		await logEntry(DILIGENT, "2026-03-30", devTaskId, 8 * H);
		expect(await rowFor(DILIGENT)).toMatchObject({
			owedFrom: null,
			targetSeconds: 88 * H,
		});
	});

	test("time before the start date does not cover a day after it", async () => {
		await setStart("2026-04-14");
		await logEntry(DILIGENT, "2026-04-13", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-10", vacationTaskId, 8 * H, false);
		expect(await rowFor(DILIGENT)).toMatchObject({
			totalSeconds: 0,
			targetSeconds: 16 * H,
			status: "behind",
		});
		const mine = await complianceService.myTargetsWithDays(ctxOf(DILIGENT), AT);
		expect(mine.dayRows.every((d) => d.loggedSeconds === 0)).toBe(true);
		expect(mine.week).toMatchObject({ totalSeconds: 0, status: "behind" });
		expect(mine.month).toMatchObject({ totalSeconds: 0, status: "behind" });
		const pace = await complianceService.myMonthPace(ctxOf(DILIGENT), AT);
		expect(pace.points.at(-1)?.deltaSeconds).toBe(-24 * H);
	});

	test("the tiles, the due curve and the pace count the same days", async () => {
		await setStart("2026-04-14");
		await logEntry(DILIGENT, "2026-04-14", devTaskId, 8 * H);
		const ctx = ctxOf(DILIGENT);
		const mine = await complianceService.myTargetsWithDays(ctx, AT);
		expect(mine.daySeconds).toBe(8 * H);
		expect(mine.week).toMatchObject({
			workingDays: 4,
			workingDaysElapsed: 2,
			workingDaysThroughToday: 3,
			targetSeconds: 32 * H,
			targetSoFarSeconds: 16 * H,
		});
		expect(mine.month).toMatchObject({
			workingDays: 13,
			workingDaysElapsed: 2,
			workingDaysThroughToday: 3,
			targetSeconds: 104 * H,
			targetSoFarSeconds: 16 * H,
			targetThroughTodaySeconds: 24 * H,
		});
		const dueOn = (date: string) =>
			mine.dayRows.find((d) => d.date === date)?.monthDueSeconds;
		expect(dueOn("2026-04-13")).toBe(0);
		expect(dueOn(today)).toBe(24 * H);
		expect(dueOn("2026-04-30")).toBe(104 * H);

		const pace = await complianceService.myMonthPace(ctx, AT);
		expect(at(pace.points, 12).deltaSeconds).toBe(0);
		expect(pace.points.at(-1)?.deltaSeconds).toBe(-16 * H);
		expect(pace.targetThroughTodaySeconds).toBe(24 * H);
	});

	test("before the start date nothing is owed today", async () => {
		await setStart("2026-04-20");
		await logEntry(DILIGENT, "2026-04-15", devTaskId, 2 * H);
		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		expect(mine.week).toMatchObject({
			targetSeconds: null,
			status: null,
			totalSeconds: 2 * H,
		});
		expect(mine.month.targetThroughTodaySeconds).toBe(0);
	});
});

describe("my month pace", () => {
	const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });

	test("the last point is the gap the month tile shows", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-01", devTaskId, 8 * H);
		await logEntry(DILIGENT, "2026-04-02", devTaskId, 6 * H);
		await logEntry(DILIGENT, "2026-04-03", vacationTaskId, 8 * H, false);
		// 2026-04-06 is a working day with nothing logged.
		await logEntry(DILIGENT, "2026-04-07", devTaskId, 9 * H);
		// Booked ahead: not in the pace.
		await logEntry(DILIGENT, "2026-04-17", vacationTaskId, 8 * H, false);

		const mine = await complianceService.myTargets(ctxOf(DILIGENT), AT);
		const pace = await complianceService.myMonthPace(ctxOf(DILIGENT), AT);
		expect(pace.points).toHaveLength(16);
		const last = present(pace.points.at(-1), "the last point");
		expect(last.date).toBe(today);
		expect(last.deltaSeconds).toBe(
			mine.month.totalSoFarSeconds -
				present(mine.month.targetThroughTodaySeconds, "the goal"),
		);
		expect(pace.targetThroughTodaySeconds).toBe(
			mine.month.targetThroughTodaySeconds,
		);
		// 1 April: 8h logged, one 8h day due.
		expect(at(pace.points, 0).deltaSeconds).toBe(0);
		// 2 April: 6h more, 8h more due.
		expect(at(pace.points, 1).deltaSeconds).toBe(-2 * H);
		expect(pace.projects.map((p) => p.seconds)).toEqual([23 * H]);
	});

	test("the first day of the month is one point", async () => {
		await setFund(176 * H);
		await logEntry(DILIGENT, "2026-04-01", devTaskId, 5 * H);
		const pace = await complianceService.myMonthPace(ctxOf(DILIGENT), {
			now: new Date("2026-04-01T12:00:00Z"),
		});
		expect(pace.points).toEqual([{ date: "2026-04-01", deltaSeconds: -3 * H }]);
	});

	test("no fund, no points", async () => {
		await logEntry(CONTRACTOR, "2026-04-01", devTaskId, 5 * H);
		const pace = await complianceService.myMonthPace(ctxOf(CONTRACTOR), AT);
		expect(pace.points).toEqual([]);
		expect(pace.targetThroughTodaySeconds).toBeNull();
		expect(pace.projects.map((p) => p.seconds)).toEqual([5 * H]);
	});
});
