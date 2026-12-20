import { afterAll, beforeAll, expect, test } from "bun:test";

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
import { createTestDb, present, type TestDb } from "../test/harness";
import { projectCardService } from "./project-card";
import type { Ctx } from "./types";

const ORG = "pcard-org";
const ADMIN = "u-pcard-admin";
const PM = "u-pcard-pm";
const WORKER = "u-pcard-worker";
const OUTSIDER = "u-pcard-outsider";
const NOW = new Date("2026-04-16T12:00:00Z");

let harness: TestDb;
let projectId: string;

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values({
		id: ORG,
		name: "Project Card Org",
		slug: ORG,
		timezone: "UTC",
		createdAt: new Date(),
	});
	const everyone = [ADMIN, PM, WORKER, OUTSIDER];
	await db.insert(user).values(
		everyone.map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(member).values(
		everyone.map((id) => ({
			id: `m-${id}`,
			organizationId: ORG,
			userId: id,
			role: id === ADMIN ? "admin" : "member",
			createdAt: new Date(),
		})),
	);
	const [c] = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Client One" })
		.returning();
	const [p] = await db
		.insert(project)
		.values({
			organizationId: ORG,
			clientId: present(c, "client").id,
			name: "Project A",
			type: "product_team" as const,
			budgetSeconds: 100 * 3600,
			budgetCadence: "total" as const,
		})
		.returning();
	projectId = present(p, "project").id;
	await db.insert(projectMember).values([
		{ organizationId: ORG, projectId, userId: PM, role: "pm" as const },
		{ organizationId: ORG, projectId, userId: WORKER, role: "member" as const },
	]);
	const [dev] = await db
		.insert(task)
		.values({
			scope: "organization" as const,
			organizationId: ORG,
			name: "Dev",
		})
		.returning();
	await db.insert(timeEntry).values([
		{
			organizationId: ORG,
			userId: WORKER,
			projectId,
			taskId: present(dev, "task").id,
			date: "2026-04-10",
			durationSeconds: 3 * 3600,
		},
		{
			organizationId: ORG,
			userId: PM,
			projectId,
			taskId: present(dev, "task").id,
			date: "2026-04-14",
			durationSeconds: 5 * 3600,
		},
		{
			organizationId: ORG,
			userId: WORKER,
			projectId,
			taskId: present(dev, "task").id,
			date: "2026-03-31",
			durationSeconds: 2 * 3600,
		},
	]);
});

afterAll(() => harness.close());

const card = (userId: string) =>
	projectCardService.get(
		{ organizationId: ORG, userId } satisfies Ctx,
		projectId,
		{
			now: NOW,
		},
	);

test("a member gets the budget and their own month, not the team", async () => {
	const c = await card(WORKER);
	expect(c.budget?.usedSeconds).toBe(10 * 3600);
	expect(c.yourMonthSeconds).toBe(3 * 3600);
	expect(c.yourLastEntry).toBe("2026-04-10");
	expect(c.team).toBeNull();
});

test("a PM also gets the team, PMs first", async () => {
	const c = await card(PM);
	expect(c.team?.map((m) => m.userId)).toEqual([PM, WORKER]);
});

test("someone not on the project gets no budget and no team", async () => {
	const c = await card(OUTSIDER);
	expect(c.budget).toBeNull();
	expect(c.team).toBeNull();
	expect(c.yourMonthSeconds).toBe(0);
	expect(c.yourLastEntry).toBeNull();
});

test("an admin off the project gets the budget and the team", async () => {
	const c = await card(ADMIN);
	expect(c.budget?.usedSeconds).toBe(10 * 3600);
	expect(c.team?.map((m) => m.userId)).toEqual([PM, WORKER]);
});

test("an open project gives an outsider the budget, not the team", async () => {
	await db
		.update(project)
		.set({ openToOrg: true })
		.where(eq(project.id, projectId));
	try {
		const c = await card(OUTSIDER);
		expect(c.budget?.usedSeconds).toBe(10 * 3600);
		expect(c.team).toBeNull();
	} finally {
		await db
			.update(project)
			.set({ openToOrg: false })
			.where(eq(project.id, projectId));
	}
});

test("a project of another organization is not found", async () => {
	await expect(
		projectCardService.get(
			{ organizationId: "other-org", userId: ADMIN },
			projectId,
		),
	).rejects.toThrow("Project not found");
});
