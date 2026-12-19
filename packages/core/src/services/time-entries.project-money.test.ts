// A member's own timesheet never carries the project's money fields.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import { client, project, task, timeEntry } from "../db/schema/domain";
import { createTestDb, present, type TestDb } from "../test/harness";
import { timeEntriesService } from "./time-entries.service";
import type { Ctx } from "./types";

const ORG_ID = "org-project-money";
const USER_ID = "user-project-money";
const DAY = "2026-08-10";
const MONEY_KEYS = ["budgetAmount", "hourlyPrice", "budgetSeconds"];

const ctx: Ctx = { organizationId: ORG_ID, userId: USER_ID };

let harness: TestDb;
let entryId = "";

beforeAll(async () => {
	harness = await createTestDb();

	await db.insert(organization).values({
		id: ORG_ID,
		name: "Money Org",
		slug: ORG_ID,
		createdAt: new Date(),
		timezone: "Europe/Zagreb",
	});
	await db.insert(user).values({
		id: USER_ID,
		name: "Tester",
		email: "project-money@example.com",
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(member).values({
		id: "member-project-money",
		organizationId: ORG_ID,
		userId: USER_ID,
		role: "member",
		createdAt: new Date(),
	});

	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG_ID, name: "Acme" })
		.returning();
	const [p] = await db
		.insert(project)
		.values({
			organizationId: ORG_ID,
			clientId: present(c, "client").id,
			name: "Farmer",
			budgetSeconds: 3600,
			budgetAmount: "1000.00",
			hourlyPrice: "50.00",
		})
		.returning();
	const [t] = await db
		.insert(task)
		.values({
			scope: "organization" as const,
			organizationId: ORG_ID,
			name: "Development",
			isAbsence: false,
		})
		.returning();
	const [e] = await db
		.insert(timeEntry)
		.values({
			organizationId: ORG_ID,
			userId: USER_ID,
			projectId: present(p, "project").id,
			taskId: present(t, "task").id,
			date: DAY,
			description: "Work",
			durationSeconds: 3600,
		})
		.returning();
	entryId = present(e, "entry").id;
});

afterAll(async () => {
	await harness.close();
});

describe("the project on a member's own entry", () => {
	test("listRange holds no budget or price", async () => {
		const rows = await timeEntriesService.listRange(ctx, {
			from: DAY,
			to: DAY,
		});
		const row = present(
			rows.find((r) => r.id === entryId),
			"the listed entry",
		);
		const entryProject = present(row.project, "the entry's project");
		expect(entryProject.name).toBe("Farmer");
		for (const key of MONEY_KEYS) expect(entryProject).not.toHaveProperty(key);
	});

	test("getOwnDetailed holds no budget or price", async () => {
		const row = present(
			await timeEntriesService.getOwnDetailed(ctx, entryId),
			"the entry",
		);
		const entryProject = present(row.project, "the entry's project");
		for (const key of MONEY_KEYS) expect(entryProject).not.toHaveProperty(key);
	});
});
