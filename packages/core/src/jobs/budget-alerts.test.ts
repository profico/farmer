import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import {
	client,
	project,
	projectMember,
	task,
	timeEntry,
} from "../db/schema/domain";
import { projectBudgetAlert } from "../db/schema/notifications";
import { memberProfile, teamLeadPerson } from "../db/schema/people";
import {
	type NotifyEvent,
	setNotifyAdaptersForTests,
} from "../services/notify";
import { projectsService } from "../services/projects.service";
import { createTestDb, present, type TestDb } from "../test/harness";
import { runBudgetAlertsOnce } from "./budget-alerts";

const ORG = "org-budget-alerts";
const PM = "u-ba-pm";
const LIST_LEAD = "u-ba-list-lead";
const PLAIN_LEAD = "u-ba-plain-lead";
const GONE_PM = "u-ba-gone-pm";
const MEMBER = "u-ba-member";
const HOUR = 3600;
const AUGUST = new Date("2026-08-15T10:00:00.000Z");
const SEPTEMBER = new Date("2026-09-02T10:00:00.000Z");

let harness: TestDb;
let clientId: string;
let taskId: string;
let monthlyId: string;
let jumpId: string;
let archivedId: string;
let noBudgetId: string;
const sent: { userId: string; event: NotifyEvent }[] = [];
let firstRun: typeof sent = [];

const log = (projectId: string, date: string, hours: number) =>
	db.insert(timeEntry).values({
		organizationId: ORG,
		userId: MEMBER,
		projectId,
		taskId,
		date,
		durationSeconds: hours * HOUR,
		description: "work",
	});

const addProject = async (
	name: string,
	values: Partial<typeof project.$inferInsert>,
) => {
	const [row] = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name, ...values })
		.returning();
	const created = present(row, name);
	await db.insert(projectMember).values(
		[
			{ userId: PM, role: "pm" as const, active: true },
			{ userId: LIST_LEAD, role: "team_lead" as const, active: true },
			{ userId: PLAIN_LEAD, role: "team_lead" as const, active: true },
			{ userId: GONE_PM, role: "pm" as const, active: false },
			{ userId: MEMBER, role: "member" as const, active: true },
		].map((m) => ({ organizationId: ORG, projectId: created.id, ...m })),
	);
	return created.id;
};

/** What one run told, for one project. */
const runFor = async (now: Date, projectId: string) => {
	sent.length = 0;
	await runBudgetAlertsOnce({ now });
	return sent.filter((s) => s.event.url?.endsWith(projectId));
};

beforeAll(async () => {
	harness = await createTestDb();
	setNotifyAdaptersForTests({
		slack: async (to, event) => {
			sent.push({ userId: to.userId, event });
			return true;
		},
		push: async () => false,
		native: async () => false,
	});
	await db.insert(organization).values({
		id: ORG,
		name: "Alerts Org",
		slug: "alerts",
		createdAt: new Date(),
	});
	const people = [PM, LIST_LEAD, PLAIN_LEAD, GONE_PM, MEMBER];
	await db.insert(user).values(
		people.map((id) => ({
			id,
			name: id,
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
			role: "member",
			createdAt: new Date(),
		})),
	);
	// Only LIST_LEAD leads people, so only LIST_LEAD holds the project as PM.
	await db.insert(teamLeadPerson).values({
		organizationId: ORG,
		leadUserId: LIST_LEAD,
		personUserId: MEMBER,
	});
	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Client" })
		.returning();
	clientId = present(c, "client").id;
	const [work] = await db
		.insert(task)
		.values({ scope: "organization", organizationId: ORG, name: "Dev" })
		.returning();
	taskId = present(work, "task").id;

	monthlyId = await addProject("monthly", {
		budgetSeconds: 10 * HOUR,
		budgetCadence: "monthly",
	});
	jumpId = await addProject("jump", { budgetSeconds: 10 * HOUR });
	archivedId = await addProject("archived", {
		budgetSeconds: 10 * HOUR,
		status: "archived",
	});
	noBudgetId = await addProject("none", {});
	await log(archivedId, "2026-08-02", 10);
	await log(noBudgetId, "2026-08-02", 10);
	await log(jumpId, "2026-08-02", 11);
	await log(monthlyId, "2026-07-30", 9);
	await log(monthlyId, "2026-08-02", 8);
});

afterAll(async () => {
	setNotifyAdaptersForTests();
	await harness.close();
});

describe("the budget alert job", () => {
	test("tells the PMs at 80% and nobody else", async () => {
		const told = await runFor(AUGUST, monthlyId);
		firstRun = [...sent];
		const who = told.map((s) => s.userId).sort();
		expect(who).toEqual([LIST_LEAD, PM].sort());
		const event = present(told[0], "event").event;
		expect(event.kind).toBe("budget-alert");
		expect(event.title).toContain("80%");
		expect(event.url).toBe(`/alerts/projects/${monthlyId}`);
	});

	test("does not tell again at the same level", async () => {
		expect(await runFor(AUGUST, monthlyId)).toEqual([]);
	});

	test("tells once more at 100%, and once", async () => {
		await log(monthlyId, "2026-08-03", 2);
		const told = await runFor(AUGUST, monthlyId);
		expect(told.length).toBe(2);
		expect(present(told[0], "event").event.title).toContain(
			"used its hours budget",
		);
		expect(await runFor(AUGUST, monthlyId)).toEqual([]);
	});

	test("a project that jumps past 100% gets one message and both claims", async () => {
		// The first run already handled it: 0% to 110% in one tick.
		const told = firstRun.filter((s) => s.event.url?.endsWith(jumpId));
		expect(told.length).toBe(2);
		expect(present(told[0], "event").event.title).toContain(
			"used its hours budget",
		);
		const claims = await db
			.select()
			.from(projectBudgetAlert)
			.where(eq(projectBudgetAlert.projectId, jumpId));
		expect(claims.map((c) => c.threshold).sort((a, b) => a - b)).toEqual([
			80, 100,
		]);
		expect(await runFor(AUGUST, jumpId)).toEqual([]);
	});

	test("a monthly budget alerts again in the next month", async () => {
		await log(monthlyId, "2026-09-01", 9);
		const told = await runFor(SEPTEMBER, monthlyId);
		expect(told.length).toBe(2);
		expect(present(told[0], "event").event.title).toContain("80%");
		expect(await runFor(SEPTEMBER, monthlyId)).toEqual([]);
	});

	test("skips an archived project and a project with no budget", async () => {
		expect(await runFor(AUGUST, archivedId)).toEqual([]);
		expect(await runFor(AUGUST, noBudgetId)).toEqual([]);
		const claims = await db.select().from(projectBudgetAlert);
		const claimed = new Set(claims.map((c) => c.projectId));
		expect(claimed.has(archivedId)).toBe(false);
		expect(claimed.has(noBudgetId)).toBe(false);
	});
});

describe("the budget alert job, on a changed budget or a missing PM", () => {
	test("a raised budget re-arms the 80% alert", async () => {
		const id = await addProject("raised", { budgetSeconds: 100 * HOUR });
		await log(id, "2026-08-02", 80);
		expect((await runFor(AUGUST, id)).length).toBe(2);
		expect(await runFor(AUGUST, id)).toEqual([]);

		await projectsService.update(
			{ organizationId: ORG, userId: PM },
			{ projectId: id, budgetHours: 200 },
		);
		expect(await runFor(AUGUST, id)).toEqual([]);

		await log(id, "2026-08-03", 80);
		const told = await runFor(AUGUST, id);
		expect(told.length).toBe(2);
		expect(present(told[0], "event").event.title).toContain("80%");
	});

	test("no PM writes no claim, and a new PM is told on the next run", async () => {
		const [row] = await db
			.insert(project)
			.values({
				organizationId: ORG,
				clientId,
				name: "no pm",
				budgetSeconds: 10 * HOUR,
			})
			.returning();
		const id = present(row, "no pm").id;
		await log(id, "2026-08-02", 9);
		expect(await runFor(AUGUST, id)).toEqual([]);
		const claims = await db
			.select()
			.from(projectBudgetAlert)
			.where(eq(projectBudgetAlert.projectId, id));
		expect(claims).toEqual([]);

		await db.insert(projectMember).values({
			organizationId: ORG,
			projectId: id,
			userId: PM,
			role: "pm",
			active: true,
		});
		const told = await runFor(AUGUST, id);
		expect(told.map((s) => s.userId)).toEqual([PM]);
	});

	test("a PM who gets no notice does not count, so no claim is written", async () => {
		const id = await addProject("away", { budgetSeconds: 10 * HOUR });
		await log(id, "2026-08-02", 9);
		await db.insert(memberProfile).values(
			[PM, LIST_LEAD].map((userId) => ({
				organizationId: ORG,
				userId,
				archivedAt: new Date(),
			})),
		);

		expect(await runFor(AUGUST, id)).toEqual([]);
		await db.delete(memberProfile);
		const ban = (banned: boolean) =>
			db
				.update(user)
				.set({ banned })
				.where(inArray(user.id, [PM, LIST_LEAD]));
		await ban(true);
		expect(await runFor(AUGUST, id)).toEqual([]);
		await ban(false);
		expect((await runFor(AUGUST, id)).length).toBeGreaterThan(0);
	});
});
