import { afterAll, beforeAll, describe, expect, test } from "bun:test";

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
import { mergeAwayDays, personCardService } from "./person-card";
import type { Ctx } from "./types";

const ORG = "card-org";
const ADMIN = "u-card-admin";
const PEER = "u-card-peer";
const AWAY = "u-card-away";
// Thursday. Away is off Thu, Fri and the next Monday.
const NOW = new Date("2026-04-16T12:00:00Z");

let harness: TestDb;

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values({
		id: ORG,
		name: "Card Org",
		slug: ORG,
		timezone: "UTC",
		createdAt: new Date(),
	});
	await db.insert(user).values(
		[ADMIN, PEER, AWAY].map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(member).values(
		[ADMIN, PEER, AWAY].map((id) => ({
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
		})
		.returning();
	const projectId = present(p, "project").id;
	await db.insert(projectMember).values(
		[PEER, AWAY].map((userId) => ({
			organizationId: ORG,
			projectId,
			userId,
			role: "member" as const,
			active: true,
		})),
	);
	const [vacation] = await db
		.insert(task)
		.values({
			scope: "site" as const,
			name: "Vacation",
			isAbsence: true,
			systemKey: "vacation" as const,
		})
		.returning();
	await db.insert(timeEntry).values(
		["2026-04-15", "2026-04-16", "2026-04-17", "2026-04-20"].map((date) => ({
			organizationId: ORG,
			userId: AWAY,
			taskId: present(vacation, "vacation task").id,
			date,
			durationSeconds: 8 * 3600,
		})),
	);
});

afterAll(() => harness.close());

const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });

describe("personCardService.get", () => {
	test("a member sees the time off from today on, without its type", async () => {
		const card = await personCardService.get(ctxOf(PEER), AWAY, { now: NOW });
		expect(card.away).toEqual([
			{ from: "2026-04-16", to: "2026-04-20", type: null },
		]);
		expect(card.sharedProjects.map((p) => p.name)).toEqual(["Project A"]);
	});

	test("an admin also sees the type", async () => {
		const card = await personCardService.get(ctxOf(ADMIN), AWAY, { now: NOW });
		expect(card.away.map((r) => r.type)).toEqual(["Vacation"]);
		expect(card.sharedProjects).toEqual([]);
	});

	test("a person outside the organization is refused", async () => {
		await expect(
			personCardService.get(ctxOf(PEER), "u-nobody", { now: NOW }),
		).rejects.toThrow(/not a member|not in/i);
	});
});

test("mergeAwayDays splits on a gap over three days and on a new type", () => {
	expect(
		mergeAwayDays([
			{ date: "2026-04-01", type: "Vacation" },
			{ date: "2026-04-03", type: "Vacation" },
			{ date: "2026-04-07", type: "Vacation" },
			{ date: "2026-04-08", type: "Sick Leave" },
		]),
	).toEqual([
		{ from: "2026-04-01", to: "2026-04-03", type: "Vacation" },
		{ from: "2026-04-07", to: "2026-04-07", type: "Vacation" },
		{ from: "2026-04-08", to: "2026-04-08", type: "Sick Leave" },
	]);
});
