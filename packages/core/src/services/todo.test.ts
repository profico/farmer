// The to-do list: which days, gaps and budgets become items, and for whom.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import {
	client,
	project,
	projectMember,
	projectShare,
	task,
	timeEntry,
} from "../db/schema/domain";
import { memberProfile, memberTypeHistory } from "../db/schema/people";
import { monthlyHourFund } from "../db/schema/settings";
import { createTestDb, present, type TestDb } from "../test/harness";
import { NotAMemberError } from "./access.service";
import { todoService } from "./todo.service";
import type { Ctx } from "./types";

const ORG = "org-todo";
const ADMIN = "u-todo-admin";
const PM = "u-todo-pm";
const PERSON = "u-todo-person";
const HOURLY = "u-todo-hourly";
const PART_TIME = "u-todo-part-time";
const PEOPLE = [ADMIN, PM, PERSON, HOURLY, PART_TIME];
const HOUR = 3600;
// A Wednesday. August 2026 starts on a Saturday and has 21 working days.
const NOW = new Date("2026-08-12T10:00:00.000Z");

const ctx = (userId: string): Ctx => ({ organizationId: ORG, userId });
const itemsOf = (userId: string) => todoService.mine(ctx(userId), { now: NOW });
const idsOf = async (userId: string) =>
	(await itemsOf(userId)).map((i) => i.id);

let harness: TestDb;
let clientId = "";
let workId = "";
let sickId = "";
let shared = "";
let low = "";
let over = "";

const addProject = async (
	name: string,
	values: Partial<typeof project.$inferInsert>,
	team: [userId: string, role: "member" | "pm"][],
) => {
	const [row] = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name, ...values })
		.returning();
	const { id } = present(row, name);
	await db.insert(projectMember).values(
		team.map(([userId, role]) => ({
			organizationId: ORG,
			projectId: id,
			userId,
			role,
		})),
	);
	return id;
};

const track = (
	userId: string,
	date: string,
	hours: number,
	projectId: string | null = null,
	taskId = workId,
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

beforeAll(async () => {
	harness = await createTestDb();
	const createdAt = new Date("2026-01-01T00:00:00.000Z");
	await db.insert(organization).values({
		id: ORG,
		name: "Todo Org",
		slug: ORG,
		timezone: "UTC",
		createdAt,
	});
	await db.insert(user).values(
		PEOPLE.map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt,
			updatedAt: createdAt,
		})),
	);
	await db.insert(member).values(
		PEOPLE.map((userId) => ({
			id: `m-${userId}`,
			organizationId: ORG,
			userId,
			role: userId === ADMIN ? "admin" : "member",
			createdAt,
		})),
	);
	await db.insert(memberProfile).values(
		PEOPLE.map((userId) => ({
			organizationId: ORG,
			userId,
			startDate: userId === PART_TIME ? "2026-01-01" : "2026-08-03",
		})),
	);
	await db.insert(memberTypeHistory).values({
		organizationId: ORG,
		userId: HOURLY,
		type: "contractor_hourly" as const,
		effectiveFrom: "2020-01-01",
	});
	await db.insert(monthlyHourFund).values({
		organizationId: ORG,
		year: 2026,
		month: 8,
		fundSeconds: 168 * HOUR,
	});
	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Client One" })
		.returning();
	clientId = present(c, "client").id;
	const [work, sick] = await db
		.insert(task)
		.values([
			{ scope: "organization", organizationId: ORG, name: "Dev" },
			{ scope: "site", name: "Sick", isAbsence: true, systemKey: "sick" },
		])
		.returning();
	workId = present(work, "work task").id;
	sickId = present(sick, "sick task").id;

	shared = await addProject("Shared", { budgetByPerson: true }, [
		[PM, "pm"],
		[PERSON, "member"],
	]);
	low = await addProject("Low", { budgetSeconds: 40 * HOUR }, [[PM, "pm"]]);
	over = await addProject("Over", { budgetSeconds: 10 * HOUR }, [[PM, "pm"]]);
	const roomy = await addProject("Roomy", { budgetSeconds: 100 * HOUR }, [
		[PM, "pm"],
	]);
	const archived = await addProject(
		"Archived",
		{ budgetSeconds: HOUR, status: "archived" },
		[[PM, "pm"]],
	);
	await db.insert(projectShare).values({
		organizationId: ORG,
		projectId: shared,
		userId: PERSON,
		month: "2026-08-01",
		sharePct: 50,
	});

	// The person's first week: a short Wednesday that Friday makes up for.
	await track(PERSON, "2026-08-03", 8, null, sickId);
	await track(PERSON, "2026-08-04", 8, shared);
	await track(PERSON, "2026-08-05", 4);
	await track(PERSON, "2026-08-06", 8);
	await track(PERSON, "2026-08-07", 12);
	// The second week: a short Monday, and nothing yet today.
	await track(PERSON, "2026-08-10", 3);
	await track(PERSON, "2026-08-11", 8);

	// The PM is on time: 8 h for each working day before today.
	await track(PM, "2026-08-03", 8, low);
	await track(PM, "2026-08-04", 8, low);
	await track(PM, "2026-08-05", 8, low);
	await track(PM, "2026-08-06", 8, low);
	await track(PM, "2026-08-07", 8, over);
	await track(PM, "2026-08-10", 4, over);
	await track(PM, "2026-08-10", 4, roomy);
	await track(PM, "2026-08-11", 8, archived);
});

afterAll(async () => {
	await harness.close();
});

describe("the to-do list of a member", () => {
	test("a short past day, not a covered one, not today, not before the start date", async () => {
		const days = (await itemsOf(PERSON)).filter((i) => i.kind === "short-day");
		expect(days.map((d) => [d.date, d.seconds])).toEqual([
			["2026-08-10", 5 * HOUR],
		]);
	});

	test("a sick day takes the person's share of the day off the project", async () => {
		const gap = (await itemsOf(PERSON)).find((i) => i.kind === "share-gap");
		// 7 working days before today are 56 h. Less 8 h sick, 50% is 24 h, so
		// the sick day removed 4 h. 8 h are tracked.
		expect(gap?.seconds).toBe(16 * HOUR);
		expect(gap?.project?.id).toBe(shared);
	});

	test("the item with the highest priority is first", async () => {
		// The gap is over 8 h, the short day is under.
		const items = await itemsOf(PERSON);
		expect(items.map((i) => [i.kind, i.priority])).toEqual([
			["share-gap", "high"],
			["short-day", "medium"],
		]);
	});

	test("no items about the team or the budget", async () => {
		expect(await idsOf(PERSON)).toEqual([
			`share-gap:${shared}`,
			"short-day:2026-08-10",
		]);
	});

	test("a person with no target owes no day", async () => {
		expect(await idsOf(HOURLY)).toEqual([]);
	});
});

describe("the to-do list of a PM", () => {
	test("the team gap, then the budgets from 80%, the most used first", async () => {
		const items = await itemsOf(PM);
		// The archived project and the project under 80% are not here.
		expect(items.map((i) => i.id)).toEqual([
			`team-gap:${shared}`,
			`budget:${over}`,
			`budget:${low}`,
		]);
		expect(items.map((i) => [i.seconds, i.people, i.usedPct])).toEqual([
			[16 * HOUR, 1, null],
			[-2 * HOUR, null, 120],
			[8 * HOUR, null, 80],
		]);
		expect(items.map((i) => i.priority)).toEqual(["high", "high", "low"]);
	});

	test("an Admin who manages no project by assignment gets no project items", async () => {
		const kinds = new Set((await itemsOf(ADMIN)).map((i) => i.kind));
		expect([...kinds]).toEqual(["short-day"]);
	});
});

test("a PM who is short of their own share is not in their team gap", async () => {
	const own = {
		organizationId: ORG,
		projectId: shared,
		userId: PM,
		month: "2026-08-01",
		sharePct: 50,
	};
	await db.insert(projectShare).values(own);
	const items = await itemsOf(PM);
	expect(items.map((i) => i.id)).toContain(`share-gap:${shared}`);
	expect(items.find((i) => i.kind === "team-gap")?.people).toBe(1);
	await db.delete(projectShare).where(eq(projectShare.userId, PM));
});

test("a day of last month is held to the figure of last month", async () => {
	// 4 h days in July (88 h over 22 working days), the full fund from August.
	await db.insert(memberTypeHistory).values([
		{
			organizationId: ORG,
			userId: PART_TIME,
			type: "employee_billable" as const,
			expectedSecondsOverride: 88 * HOUR,
			effectiveFrom: "2020-01-01",
			effectiveUntil: "2026-08-01",
		},
		{
			organizationId: ORG,
			userId: PART_TIME,
			type: "employee_billable" as const,
			effectiveFrom: "2026-08-01",
		},
	]);
	for (const date of ["20", "21", "22", "23", "24", "27", "28", "29", "30"]) {
		await track(PART_TIME, `2026-07-${date}`, 4);
	}
	const items = await todoService.mine(ctx(PART_TIME), {
		now: new Date("2026-08-03T12:00:00.000Z"),
	});
	expect(items.map((i) => [i.date, i.seconds])).toEqual([
		["2026-07-31", 4 * HOUR],
	]);
	// 4 h is the whole day here, so an empty one is high.
	expect(items[0]?.priority).toBe("high");
});

test("an archived person owes no day", async () => {
	const archive = (archivedAt: Date | null) =>
		db
			.update(memberProfile)
			.set({ archivedAt })
			.where(eq(memberProfile.userId, ADMIN));
	expect(await idsOf(ADMIN)).not.toEqual([]);
	await archive(NOW);
	await expect(idsOf(ADMIN)).rejects.toThrow(NotAMemberError);
	await archive(null);
});
