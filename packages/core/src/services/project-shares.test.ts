// Budget lines for each person: which share applies to a month, the agreed
// time (the share of Expected), who may set a share and who sees which line.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { auditEvent } from "../db/schema/audit";
import { member, organization, user } from "../db/schema/auth";
import {
	client,
	project,
	projectMember,
	projectShare,
	task,
	timeEntry,
} from "../db/schema/domain";
import { projectBudgetAlert } from "../db/schema/notifications";
import { memberProfile } from "../db/schema/people";
import { monthlyHourFund } from "../db/schema/settings";
import { runBudgetAlertsOnce } from "../jobs/budget-alerts";
import { shareGapSeconds } from "../lib/share-gap";
import { at, createTestDb, present, type TestDb } from "../test/harness";
import { AccessError } from "./access.service";
import { projectBudgetsService } from "./project-budgets.service";
import {
	agreedSecondsOf,
	projectSharesService,
	resolveShare,
} from "./project-shares.service";
import { projectsService } from "./projects.service";
import type { Ctx } from "./types";

const ORG = "org-shares";
const ADMIN = "u-sh-admin";
const PM = "u-sh-pm";
const OTHER_PM = "u-sh-other-pm";
const PERSON_A = "u-sh-a";
const PERSON_B = "u-sh-b";
const OUTSIDER = "u-sh-outsider";
const HOUR = 3600;
const NOW = new Date("2026-08-15T10:00:00.000Z");
const AUG = "2026-08-01";

/** A fresh Ctx for each call: `Access` is memoized on the object. */
const ctx = (userId: string): Ctx => ({ organizationId: ORG, userId });

let harness: TestDb;
let clientId: string;
let workId: string;
let sickId: string;
let projectA: string;
let projectB: string;
let plain: string;

const addProject = async (
	name: string,
	values: Partial<typeof project.$inferInsert>,
	team: [userId: string, role: "member" | "pm"][],
) => {
	const [row] = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name, ...values })
		.returning();
	const created = present(row, name);
	await db.insert(projectMember).values(
		team.map(([userId, role]) => ({
			organizationId: ORG,
			projectId: created.id,
			userId,
			role,
		})),
	);
	return created.id;
};

const track = (
	userId: string,
	projectId: string | null,
	date: string,
	hours: number,
	taskId: string,
) =>
	db.insert(timeEntry).values({
		organizationId: ORG,
		userId,
		projectId,
		taskId,
		date,
		durationSeconds: hours * HOUR,
		description: "work",
	});

const lineOf = async (caller: string, userId: string, month = AUG) => {
	const result = await projectSharesService.lines(ctx(caller), projectA, {
		month,
		now: NOW,
	});
	return result?.lines.find((l) => l.userId === userId);
};

const auditRows = (kind: string) =>
	db
		.select()
		.from(auditEvent)
		.where(and(eq(auditEvent.organizationId, ORG), eq(auditEvent.kind, kind)));

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values({
		id: ORG,
		name: "Shares Org",
		slug: ORG,
		createdAt: new Date(),
	});
	const people = [ADMIN, PM, OTHER_PM, PERSON_A, PERSON_B, OUTSIDER];
	await db.insert(user).values(
		people.map((id) => ({
			id,
			name: id === PERSON_A ? "Person A" : id,
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(member).values(
		people.map((userId) => ({
			id: `m-${userId}`,
			organizationId: ORG,
			userId,
			role: userId === ADMIN ? "admin" : "member",
			createdAt: new Date("2026-01-01T00:00:00.000Z"),
		})),
	);
	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Client One" })
		.returning();
	clientId = present(c, "client").id;
	const [work, sick] = await db
		.insert(task)
		.values([
			{ scope: "organization", organizationId: ORG, name: "Dev" },
			{
				scope: "site",
				name: "Sick Leave",
				isAbsence: true,
				systemKey: "sick",
			},
		])
		.returning();
	workId = present(work, "work task").id;
	sickId = present(sick, "sick task").id;

	projectA = await addProject("Project A", { budgetByPerson: true }, [
		[PM, "pm"],
		[PERSON_A, "member"],
		[PERSON_B, "member"],
	]);
	projectB = await addProject("Project B", { budgetByPerson: true }, [
		[OTHER_PM, "pm"],
	]);
	plain = await addProject("Project C", {}, [
		[PM, "pm"],
		[PERSON_A, "member"],
	]);

	// August 2026 has 21 working days: a fund of 168 h. July has no fund.
	await db.insert(monthlyHourFund).values({
		organizationId: ORG,
		year: 2026,
		month: 8,
		fundSeconds: 168 * HOUR,
	});
	await track(PERSON_A, projectA, "2026-08-03", 40, workId);
	await track(PERSON_A, projectA, "2026-07-30", 5, workId);
	await track(PERSON_A, plain, "2026-08-04", 9, workId);
	await track(PERSON_A, null, "2026-08-04", 16, sickId);
	await track(PERSON_B, projectA, "2026-08-05", 7, workId);
});

afterAll(async () => {
	await harness.close();
});

describe("resolveShare", () => {
	const row = (month: string, sharePct: number | null, flexible = false) => ({
		month,
		sharePct,
		flexible,
	});

	test("a fixed share carries forward to later months", () => {
		const rows = [row("2026-01-01", 50)];
		expect(resolveShare(rows, "2026-01-01")).toEqual({
			sharePct: 50,
			flexible: false,
		});
		expect(resolveShare(rows, "2026-09-01")?.sharePct).toBe(50);
	});

	test("no row applies before the first month", () => {
		expect(resolveShare([row("2026-03-01", 100)], "2026-02-01")).toBeNull();
	});

	test("a later row overrides from its own month on", () => {
		const rows = [row("2026-03-01", 100), row("2026-01-01", 50)];
		expect(resolveShare(rows, "2026-02-01")?.sharePct).toBe(50);
		expect(resolveShare(rows, "2026-03-01")?.sharePct).toBe(100);
		expect(resolveShare(rows, "2026-05-01")?.sharePct).toBe(100);
	});

	test("a flexible share does not carry forward", () => {
		const rows = [row("2026-01-01", 40, true)];
		expect(resolveShare(rows, "2026-01-01")).toEqual({
			sharePct: 40,
			flexible: true,
		});
		expect(resolveShare(rows, "2026-02-01")).toEqual({
			sharePct: null,
			flexible: true,
		});
	});

	test("a fixed row after a flexible one applies again", () => {
		const rows = [row("2026-01-01", 40, true), row("2026-04-01", 50)];
		expect(resolveShare(rows, "2026-03-01")?.sharePct).toBeNull();
		expect(resolveShare(rows, "2026-06-01")).toEqual({
			sharePct: 50,
			flexible: false,
		});
	});
});

describe("agreed time", () => {
	test("a share of Expected, with the absence of the month taken out", async () => {
		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: AUG,
			sharePct: 50,
			flexible: false,
		});
		const line = present(await lineOf(PM, PERSON_A), "line of Person A");
		// 168 h fund, 2 sick days (16 h): Expected 152 h, 50% is 76 h.
		expect(line.expectedSeconds).toBe(152 * HOUR);
		expect(line.agreedSeconds).toBe(76 * HOUR);
	});

	test("tracked time counts this project and this month only", async () => {
		const line = present(await lineOf(PM, PERSON_A), "line of Person A");
		expect(line.trackedSeconds).toBe(40 * HOUR);
	});

	test("rounding follows the share", () => {
		expect(agreedSecondsOf(100 * HOUR, 33)).toBe(33 * HOUR);
		expect(agreedSecondsOf(null, 50)).toBeNull();
		expect(agreedSecondsOf(100 * HOUR, null)).toBeNull();
	});

	test("a share set before a month without a fund has no agreed time", async () => {
		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: "2026-07-01",
			sharePct: 50,
			flexible: false,
		});
		const line = present(await lineOf(PM, PERSON_A, "2026-07-01"), "July line");
		expect(line.expectedSeconds).toBeNull();
		expect(line.agreedSeconds).toBeNull();
		expect(line.trackedSeconds).toBe(5 * HOUR);
	});

	test("a flexible person with no row for the month has an unknown share", async () => {
		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_B,
			month: "2026-07-01",
			sharePct: 25,
			flexible: true,
		});
		const line = present(await lineOf(PM, PERSON_B), "line of Person B");
		expect(line.flexible).toBe(true);
		expect(line.sharePct).toBeNull();
		expect(line.agreedSeconds).toBeNull();
		expect(line.trackedSeconds).toBe(7 * HOUR);

		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_B,
			month: AUG,
			sharePct: 25,
			flexible: true,
		});
		const typed = present(await lineOf(PM, PERSON_B), "typed line");
		expect(typed.agreedSeconds).toBe(42 * HOUR);
	});
});

// NOW is Saturday 15 August: 10 of 21 working days elapsed, 80 h of the fund.
describe("the gap so far", () => {
	test("the agreed time so far is the share of the elapsed fund minus absence", async () => {
		const a = present(await lineOf(PM, PERSON_A), "line of Person A");
		// (80 h - 16 h sick) x 50%; 40 h tracked covers it.
		expect(a.agreedSoFarSeconds).toBe(32 * HOUR);
		expect(shareGapSeconds(a)).toBeNull();
		const b = present(await lineOf(PM, PERSON_B), "line of Person B");
		// 80 h x 25% = 20 h, 7 h tracked.
		expect(shareGapSeconds(b)).toBe(13 * HOUR);
	});

	test("time dated after today and absence booked later do not move it", async () => {
		const added = [
			...(await track(
				PERSON_B,
				projectA,
				"2026-08-20",
				13,
				workId,
			).returning()),
			...(await track(PERSON_B, null, "2026-08-24", 8, sickId).returning()),
		];
		const b = present(await lineOf(PM, PERSON_B), "line of Person B");
		// The later describes read Person B's month without these two.
		await db.delete(timeEntry).where(
			inArray(
				timeEntry.id,
				added.map((row) => row.id),
			),
		);
		expect(b.trackedSeconds).toBe(20 * HOUR);
		expect(b.trackedSoFarSeconds).toBe(7 * HOUR);
		expect(b.agreedSoFarSeconds).toBe(20 * HOUR);
		expect(shareGapSeconds(b)).toBe(13 * HOUR);
	});

	test("the days before the start date are not owed", async () => {
		await db.insert(memberProfile).values({
			organizationId: ORG,
			userId: PERSON_B,
			startDate: AUG.replace("-01", "-31"),
		});
		expect((await lineOf(PM, PERSON_B))?.agreedSoFarSeconds).toBe(0);
		await db.delete(memberProfile).where(eq(memberProfile.userId, PERSON_B));
	});

	test("absence before the start date takes nothing off", async () => {
		await db.insert(memberProfile).values({
			organizationId: ORG,
			userId: PERSON_B,
			startDate: "2026-08-10",
		});
		const [early] = await track(
			PERSON_B,
			null,
			"2026-08-04",
			8,
			sickId,
		).returning();
		const line = await lineOf(PM, PERSON_B);
		// 5 working days since the 10th are 40 h, x 25%.
		expect(line?.agreedSoFarSeconds).toBe(10 * HOUR);
		// 16 working days from the 10th to the 31st are 128 h, x 25%.
		expect(line?.agreedSeconds).toBe(32 * HOUR);
		await db
			.delete(timeEntry)
			.where(eq(timeEntry.id, present(early, "early absence").id));
		await db.delete(memberProfile).where(eq(memberProfile.userId, PERSON_B));
	});

	test("a late join day alone does not lower the agreed month", async () => {
		const joined = (day: string) =>
			db
				.update(member)
				.set({ createdAt: new Date(`${day}T00:00:00.000Z`) })
				.where(eq(member.id, `m-${PERSON_B}`));
		await joined("2026-08-10");
		const line = await lineOf(PM, PERSON_B);
		await joined("2026-01-01");
		// Their first time is on the 5th: 8 working days are 64 h, x 25%.
		expect(line?.agreedSoFarSeconds).toBe(16 * HOUR);
		expect(line?.agreedSeconds).toBe(42 * HOUR);
	});

	test("a month that has not started has no gap", async () => {
		const [fund] = await db
			.insert(monthlyHourFund)
			.values({
				organizationId: ORG,
				year: 2026,
				month: 9,
				fundSeconds: 176 * HOUR,
			})
			.returning();
		const a = present(
			await lineOf(PM, PERSON_A, "2026-09-01"),
			"September line",
		);
		// The later describes read September without a fund.
		await db
			.delete(monthlyHourFund)
			.where(eq(monthlyHourFund.id, present(fund, "September fund").id));
		expect(a.agreedSeconds).toBe(88 * HOUR);
		expect(a.agreedSoFarSeconds).toBe(0);
		expect(shareGapSeconds(a)).toBeNull();
	});

	test("a month that is over counts all of it", async () => {
		const result = await projectSharesService.lines(ctx(PM), projectA, {
			month: AUG,
			now: new Date("2026-09-10T10:00:00.000Z"),
		});
		const b = present(
			result?.lines.find((l) => l.userId === PERSON_B),
			"August line of Person B",
		);
		// 168 h x 25% = 42 h agreed, 7 h tracked.
		expect(b.agreedSoFarSeconds).toBe(b.agreedSeconds);
		expect(b.trackedSoFarSeconds).toBe(b.trackedSeconds);
		expect(shareGapSeconds(b)).toBe(35 * HOUR);
	});

	test("ownOnly gives a PM only their own line", async () => {
		const projectD = await addProject("Project D", { budgetByPerson: true }, [
			[OTHER_PM, "pm"],
			[PERSON_A, "member"],
		]);
		// Rows written directly: the audit tests below count share events.
		// Person A's 0% keeps Project D off Person A's Home list.
		await db.insert(projectShare).values(
			[
				{ userId: OTHER_PM, sharePct: 50 },
				{ userId: PERSON_A, sharePct: 0 },
			].map((share) => ({
				...share,
				organizationId: ORG,
				projectId: projectD,
				month: AUG,
				flexible: false,
			})),
		);
		const all = await projectSharesService.lines(ctx(OTHER_PM), projectD, {
			now: NOW,
		});
		expect(all?.lines).toHaveLength(2);
		const own = await projectSharesService.lines(ctx(OTHER_PM), projectD, {
			now: NOW,
			ownOnly: true,
		});
		expect(own?.lines.map((l) => l.userId)).toEqual([OTHER_PM]);
	});

	test("a month without a fund has an unknown gap", async () => {
		const a = present(await lineOf(PM, PERSON_A, "2026-07-01"), "July line");
		expect(shareGapSeconds(a)).toBeNull();
	});

	test("Home lists only the caller's own projects with a gap", async () => {
		expect(
			await projectSharesService.myGaps(ctx(PERSON_B), { now: NOW }),
		).toEqual([
			{
				projectId: projectA,
				name: "Project A",
				code: null,
				icon: null,
				sharePct: 25,
				agreedSoFarSeconds: 20 * HOUR,
				gapSeconds: 13 * HOUR,
			},
		]);
		expect(
			await projectSharesService.myGaps(ctx(PERSON_A), { now: NOW }),
		).toEqual([]);
	});

	test("the Projects list sums the team for a PM, the own line for a member", async () => {
		const projectE = await addProject("Project E", { budgetByPerson: true }, [
			[OTHER_PM, "pm"],
			[PERSON_B, "member"],
			[PERSON_A, "member"],
		]);
		// Nobody tracked on Project E. Person A's 0% leaves no gap.
		await db.insert(projectShare).values(
			[
				{ userId: OTHER_PM, sharePct: 50 },
				{ userId: PERSON_B, sharePct: 25 },
				{ userId: PERSON_A, sharePct: 0 },
			].map((share) => ({
				...share,
				organizationId: ORG,
				projectId: projectE,
				month: AUG,
				flexible: false,
			})),
		);
		const gapOn = async (userId: string) =>
			(
				await projectSharesService.gapsByProject(ctx(userId), { now: NOW })
			).find((g) => g.projectId === projectE);
		// 80 h so far: 40 h for the PM, 20 h for Person B.
		expect(await gapOn(OTHER_PM)).toEqual({
			projectId: projectE,
			people: 2,
			gapSeconds: 60 * HOUR,
			own: false,
		});
		expect(await gapOn(PERSON_B)).toEqual({
			projectId: projectE,
			people: 1,
			gapSeconds: 20 * HOUR,
			own: true,
		});
		expect(await gapOn(PERSON_A)).toBeUndefined();
	});
});

describe("access", () => {
	test("a plain member sees only their own line", async () => {
		const own = await projectSharesService.lines(ctx(PERSON_A), projectA, {
			month: AUG,
			now: NOW,
		});
		expect(own?.lines.map((l) => l.userId)).toEqual([PERSON_A]);
		const all = await projectSharesService.lines(ctx(PM), projectA, {
			month: AUG,
			now: NOW,
		});
		expect(all?.lines.map((l) => l.userId).sort()).toEqual([
			PERSON_A,
			PERSON_B,
		]);
	});

	test("an admin sees every line", async () => {
		const all = await projectSharesService.lines(ctx(ADMIN), projectA, {
			month: AUG,
			now: NOW,
		});
		expect(all?.lines).toHaveLength(2);
	});

	test("a person who cannot track on the project gets nothing", async () => {
		await expect(
			projectSharesService.lines(ctx(OUTSIDER), projectA, { now: NOW }),
		).rejects.toBeInstanceOf(AccessError);
	});

	test("a project without lines for each person has none", async () => {
		expect(
			await projectSharesService.lines(ctx(PM), plain, { now: NOW }),
		).toBeNull();
	});

	test("the month defaults to this month in the organization's zone", async () => {
		const result = await projectSharesService.lines(ctx(PM), projectA, {
			now: NOW,
		});
		expect(result?.month).toBe(AUG);
	});

	test("a member cannot set or clear a share", async () => {
		const input = {
			projectId: projectA,
			userId: PERSON_A,
			month: AUG,
			sharePct: 100,
			flexible: false,
		};
		await expect(
			projectSharesService.set(ctx(PERSON_A), input),
		).rejects.toBeInstanceOf(AccessError);
		await expect(
			projectSharesService.clear(ctx(PERSON_A), input),
		).rejects.toBeInstanceOf(AccessError);
	});

	test("a PM of another project cannot set a share", async () => {
		await expect(
			projectSharesService.set(ctx(OTHER_PM), {
				projectId: projectA,
				userId: PERSON_A,
				month: AUG,
				sharePct: 100,
				flexible: false,
			}),
		).rejects.toBeInstanceOf(AccessError);
		expect((await lineOf(PM, PERSON_A))?.sharePct).toBe(50);
	});

	test("a person who is not assigned gets no share", async () => {
		await expect(
			projectSharesService.set(ctx(ADMIN), {
				projectId: projectA,
				userId: OUTSIDER,
				month: AUG,
				sharePct: 50,
				flexible: false,
			}),
		).rejects.toThrow("not assigned");
		await expect(
			projectSharesService.set(ctx(OTHER_PM), {
				projectId: projectB,
				userId: PERSON_A,
				month: AUG,
				sharePct: 50,
				flexible: false,
			}),
		).rejects.toThrow("not assigned");
	});

	test("a project with budgetByPerson off refuses a share", async () => {
		await expect(
			projectSharesService.set(ctx(PM), {
				projectId: plain,
				userId: PERSON_A,
				month: AUG,
				sharePct: 50,
				flexible: false,
			}),
		).rejects.toThrow("Turn on allocation by share");
	});
});

describe("audit and clear", () => {
	test("a set records one event, and a set that changes nothing none", async () => {
		const before = (await auditRows("project.share_set")).length;
		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: "2026-10-01",
			sharePct: 60,
			flexible: false,
		});
		await projectSharesService.set(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: "2026-10-01",
			sharePct: 60,
			flexible: false,
		});
		const rows = await auditRows("project.share_set");
		expect(rows).toHaveLength(before + 1);
		const last = present(rows.at(-1), "audit row");
		expect(last.subjectUserId).toBe(PERSON_A);
		expect(last.actorUserId).toBe(PM);
		expect(last.targetLabel).toBe("Project A");
	});

	test("clear removes the row of the month and records it", async () => {
		await projectSharesService.clear(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: "2026-10-01",
		});
		expect((await lineOf(PM, PERSON_A, "2026-10-01"))?.sharePct).toBe(50);
		expect(await auditRows("project.share_cleared")).toHaveLength(1);
		await projectSharesService.clear(ctx(PM), {
			projectId: projectA,
			userId: PERSON_A,
			month: "2026-10-01",
		});
		expect(await auditRows("project.share_cleared")).toHaveLength(1);
	});

	test("rows lists the share of each person for the month", async () => {
		const rows = await projectSharesService.rows(ctx(PM), projectA, AUG);
		const a = present(
			rows.find((r) => r.userId === PERSON_A),
			"row of Person A",
		);
		expect(a).toEqual({
			userId: PERSON_A,
			sharePct: 50,
			flexible: false,
			own: true,
		});
		expect(at(rows, 0).userId).toBeTruthy();
	});
});

describe("the project preset", () => {
	test("a product team starts with lines for each person", async () => {
		const created = await projectsService.create(ctx(ADMIN), {
			name: "Project D",
			clientId,
			type: "product_team",
		});
		expect(created.budgetByPerson).toBe(true);
	});

	test("another type starts without, and an explicit value wins", async () => {
		const fixed = await projectsService.create(ctx(ADMIN), {
			name: "Project E",
			clientId,
			type: "fixed_scope",
		});
		expect(fixed.budgetByPerson).toBe(false);
		const off = await projectsService.create(ctx(ADMIN), {
			name: "Project F",
			clientId,
			type: "product_team",
			budgetByPerson: false,
		});
		expect(off.budgetByPerson).toBe(false);
	});

	test("the type presets the cadence, and money fits any type", async () => {
		const maintenance = await projectsService.create(ctx(ADMIN), {
			name: "Project G",
			clientId,
			type: "maintenance",
			budgetAmount: "1000",
			hourlyPrice: "80",
		});
		expect(maintenance.budgetCadence).toBe("monthly");
		expect(maintenance.budgetAmount).toBe("1000.00");
		expect(maintenance.hourlyPrice).toBe("80.00");
	});

	test("the setting is a project setting, audited on update", async () => {
		await projectsService.update(ctx(PM), {
			projectId: plain,
			budgetByPerson: true,
		});
		const rows = await auditRows("project.updated");
		expect(
			rows.some((r) => JSON.stringify(r.changes).includes("budgetByPerson")),
		).toBe(true);
	});
});

describe("the budget of a project with a budget for each person", () => {
	let lines: string;

	beforeAll(async () => {
		lines = await addProject("Project H", { budgetByPerson: true }, [
			[PM, "pm"],
			[PERSON_A, "member"],
			[PERSON_B, "member"],
		]);
		const set = (userId: string, sharePct: number) =>
			projectSharesService.set(ctx(PM), {
				projectId: lines,
				userId,
				month: AUG,
				sharePct,
				flexible: false,
			});
		await set(PERSON_A, 100);
		await set(PERSON_B, 50);
		await track(PERSON_A, lines, "2026-08-06", 100, workId);
		await track(PERSON_B, lines, "2026-08-07", 90, workId);
	});

	// Expected: A 152 h (168 h less 16 h sick), B 168 h. Agreed: 152 h + 84 h.
	const AGREED = 236 * HOUR;

	test("the budget is the sum of the agreed time, monthly", async () => {
		const usage = present(
			await projectBudgetsService.usage(ctx(PM), lines, { now: NOW }),
			"usage",
		);
		expect(usage.budgetSeconds).toBe(AGREED);
		expect(usage.cadence).toBe("monthly");
		expect(usage.usedSeconds).toBe(190 * HOUR);
		expect(usage.window).toEqual({ from: AUG, to: "2026-08-31" });
	});

	test("the batch holds it, and the series draws it", async () => {
		const all = await projectBudgetsService.usageMany(ctx(PM), [lines], {
			now: NOW,
		});
		expect(at(all, 0).budgetSeconds).toBe(AGREED);
		const series = present(
			await projectBudgetsService.series(ctx(PM), lines, { now: NOW }),
			"series",
		);
		expect(series.unit).toBe("day");
	});

	test("a month with no agreed time has no budget meter", async () => {
		const usage = await projectBudgetsService.usage(ctx(PM), lines, {
			now: new Date("2026-07-15T10:00:00.000Z"),
		});
		expect(usage).toBeNull();
	});

	test("the alert counts the sum, once for the month", async () => {
		await runBudgetAlertsOnce({ now: NOW });
		await runBudgetAlertsOnce({ now: NOW });
		const claimed = await db
			.select()
			.from(projectBudgetAlert)
			.where(eq(projectBudgetAlert.projectId, lines));
		// 190 h is 80.5% of 236 h and under 100%.
		expect(claimed.map((c) => c.threshold)).toEqual([80]);
		expect(at(claimed, 0).windowStart).toBe(AUG);
	});

	test("create stores a monthly budget and no typed hours", async () => {
		const created = await projectsService.create(ctx(ADMIN), {
			name: "Project I",
			clientId,
			type: "product_team",
			budgetCadence: "yearly",
		});
		expect(created.budgetByPerson).toBe(true);
		expect(created.budgetCadence).toBe("monthly");
		expect(created.budgetSeconds).toBeNull();
	});

	test("turning the setting on stores the same", async () => {
		const created = await projectsService.create(ctx(ADMIN), {
			name: "Project J",
			clientId,
			type: "fixed_scope",
			budgetHours: 50,
			budgetCadence: "total",
		});
		expect(created.budgetSeconds).toBe(50 * HOUR);
		const updated = await projectsService.update(ctx(ADMIN), {
			projectId: created.id,
			budgetByPerson: true,
		});
		expect(updated.budgetCadence).toBe("monthly");
		expect(updated.budgetSeconds).toBeNull();
	});

	test("typed hours are refused while the setting is on", async () => {
		const message = "Turn off allocation by share to set budget hours";
		await expect(
			projectsService.create(ctx(ADMIN), {
				name: "Project I2",
				clientId,
				type: "product_team",
				budgetHours: 400,
			}),
		).rejects.toThrow(message);
		await expect(
			projectsService.update(ctx(PM), { projectId: lines, budgetHours: 10 }),
		).rejects.toThrow(message);
		await expect(
			projectsService.update(ctx(ADMIN), {
				projectId: plain,
				budgetByPerson: true,
				budgetHours: 10,
			}),
		).rejects.toThrow(message);
		// Turned off in the same patch, the hours are fine.
		const off = await projectsService.update(ctx(ADMIN), {
			projectId: plain,
			budgetByPerson: false,
			budgetHours: 10,
		});
		expect(off.budgetSeconds).toBe(10 * HOUR);
	});

	test("a member sees their own line as the budget, never the sum", async () => {
		const a = present(
			await projectBudgetsService.usage(ctx(PERSON_A), lines, { now: NOW }),
			"usage of A",
		);
		expect([a.budgetSeconds, a.usedSeconds]).toEqual([152 * HOUR, 100 * HOUR]);
		const b = present(
			await projectBudgetsService.usage(ctx(PERSON_B), lines, { now: NOW }),
			"usage of B",
		);
		expect([b.budgetSeconds, b.usedSeconds]).toEqual([84 * HOUR, 90 * HOUR]);
		expect(b.pace?.timePct).toBe(a.pace?.timePct);
		const many = await projectBudgetsService.usageMany(ctx(PERSON_A), [lines], {
			now: NOW,
		});
		expect(many.map((u) => u.budgetSeconds)).toEqual([152 * HOUR]);
		const series = present(
			await projectBudgetsService.series(ctx(PERSON_A), lines, { now: NOW }),
			"series of A",
		);
		expect(series.periods.reduce((sum, p) => sum + p.seconds, 0)).toBe(
			100 * HOUR,
		);
	});

	test("a member with no line has no meter", async () => {
		const bare = await addProject("Project L", { budgetByPerson: true }, [
			[PM, "pm"],
			[PERSON_A, "member"],
		]);
		expect(
			await projectBudgetsService.usage(ctx(PERSON_A), bare, { now: NOW }),
		).toBeNull();
		expect(
			await projectBudgetsService.usageMany(ctx(PERSON_A), [bare], {
				now: NOW,
			}),
		).toEqual([]);
		expect(
			await projectBudgetsService.series(ctx(PERSON_A), bare, { now: NOW }),
		).toBeNull();
	});

	test("a share write starts the thresholds over", async () => {
		const rearm = await addProject("Project K", { budgetByPerson: true }, [
			[PM, "pm"],
			[PERSON_A, "member"],
			[PERSON_B, "member"],
		]);
		const share = (userId: string, sharePct: number) =>
			projectSharesService.set(ctx(PM), {
				projectId: rearm,
				userId,
				month: AUG,
				sharePct,
				flexible: false,
			});
		const thresholds = async () =>
			(
				await db
					.select()
					.from(projectBudgetAlert)
					.where(eq(projectBudgetAlert.projectId, rearm))
			)
				.map((c) => c.threshold)
				.sort((x, y) => x - y);
		await share(PERSON_A, 100);
		await track(PERSON_A, rearm, "2026-08-10", 160, workId);
		await runBudgetAlertsOnce({ now: NOW });
		expect(await thresholds()).toEqual([80, 100]);

		// The sum rises to 236 h, then 250 h are tracked.
		await share(PERSON_B, 50);
		expect(await thresholds()).toEqual([]);
		await track(PERSON_B, rearm, "2026-08-11", 90, workId);
		await runBudgetAlertsOnce({ now: NOW });
		expect(await thresholds()).toEqual([80, 100]);

		await projectSharesService.clear(ctx(PM), {
			projectId: rearm,
			userId: PERSON_B,
			month: AUG,
		});
		expect(await thresholds()).toEqual([]);
	});
});
