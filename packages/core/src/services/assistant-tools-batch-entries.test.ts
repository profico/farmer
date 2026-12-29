// `create_time_entries`: many entries in one call, each accepted or refused on
// its own, and the checklist a person approves first.

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";

import { eq } from "drizzle-orm";
import { z } from "zod";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import { client, project, task, timeEntry } from "../db/schema/domain";
import { at, createTestDb, present, type TestDb } from "../test/harness";
import { findTool } from "./assistant-tools";
import type { Ctx } from "./types";

const ORG = "org-batch-entries";
const USER = "user-batch-entries";
const HOUR = 3600;
const STALE_ID = "00000000-0000-4000-8000-000000000000";

const ctx = (): Ctx => ({ organizationId: ORG, userId: USER });
const tool = () => present(findTool("create_time_entries"), "the tool");

const batchResult = z.object({
	created: z.array(
		z.object({
			id: z.string(),
			date: z.string(),
			hours: z.number(),
		}),
	),
	failed: z.array(
		z.object({
			date: z.string(),
			taskId: z.string(),
			projectId: z.string().nullable(),
			hours: z.number().nullable(),
			reason: z.string(),
		}),
	),
});

let harness: TestDb;
let projectId = "";
let taskId = "";

const entry = (date: string, hours: number, description = "Work") => ({
	date,
	projectId,
	taskId,
	description,
	durationSeconds: hours * HOUR,
});

const stored = () =>
	db.select().from(timeEntry).where(eq(timeEntry.userId, USER));

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values({
		id: ORG,
		name: "Batch entries",
		slug: ORG,
		createdAt: new Date(),
	});
	await db.insert(user).values({
		id: USER,
		name: "Tester",
		email: "batch@example.com",
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	});
	await db.insert(member).values({
		id: "member-batch-entries",
		organizationId: ORG,
		userId: USER,
		role: "owner",
		createdAt: new Date(),
	});
	const clients = await db
		.insert(client)
		.values({ organizationId: ORG, name: "Client One" })
		.returning();
	const projects = await db
		.insert(project)
		.values({
			organizationId: ORG,
			clientId: at(clients, 0).id,
			name: "Project A",
		})
		.returning();
	projectId = at(projects, 0).id;
	const tasks = await db
		.insert(task)
		.values({
			scope: "organization" as const,
			organizationId: ORG,
			name: "Development",
			isAbsence: false,
		})
		.returning();
	taskId = at(tasks, 0).id;
});

afterAll(async () => {
	await harness.close();
});

beforeEach(async () => {
	await db.delete(timeEntry);
});

describe("create_time_entries", () => {
	test("logs entries on several days", async () => {
		const result = batchResult.parse(
			await tool().run(ctx(), {
				entries: [entry("2026-08-10", 2), entry("2026-08-11", 1.5)],
			}),
		);
		expect(result.failed).toEqual([]);
		expect(result.created.map((row) => [row.date, row.hours])).toEqual([
			["2026-08-10", 2],
			["2026-08-11", 1.5],
		]);
		expect(await stored()).toHaveLength(2);
	});

	test("a refused entry is named by its fields and the others stay", async () => {
		const result = batchResult.parse(
			await tool().run(ctx(), {
				entries: [
					entry("2026-08-10", 20),
					{ ...entry("2026-08-10", 1), taskId: STALE_ID },
					entry("2026-08-10", 5),
					entry("2026-08-11", 1),
				],
			}),
		);
		expect(result.created.map((row) => row.hours)).toEqual([20, 1]);
		expect(at(result.failed, 0)).toMatchObject({
			date: "2026-08-10",
			taskId: STALE_ID,
			projectId,
			hours: 1,
		});
		expect(at(result.failed, 1)).toMatchObject({ taskId, hours: 5 });
		expect(at(result.failed, 0).reason).toContain("Call list_tasks");
		expect(at(result.failed, 1).reason).toContain("more than 24 hours");
		expect(await stored()).toHaveLength(2);
	});

	test("a fill block is sized after the entries behind it in the list", async () => {
		const result = batchResult.parse(
			await tool().run(ctx(), {
				entries: [
					{ date: "2026-08-10", projectId, taskId, fillsDay: true },
					entry("2026-08-10", 3),
				],
			}),
		);
		expect(result.failed).toEqual([]);
		expect(result.created.map((row) => row.hours)).toEqual([3, 5]);
		const total = (await stored()).reduce(
			(sum, row) => sum + row.durationSeconds,
			0,
		);
		expect(total).toBe(8 * HOUR);
	});

	test("one entry with a bad shape writes nothing", async () => {
		await expect(
			tool().run(ctx(), {
				entries: [
					entry("2026-08-10", 1),
					{ ...entry("2026-08-10", 1), durationSeconds: 1000 },
				],
			}),
		).rejects.toThrow("15-minute steps");
		expect(await stored()).toHaveLength(0);
	});

	test("the card names the day, the task and the project of each row", async () => {
		const card = await tool().preview?.(ctx(), {
			entries: [entry("2026-08-10", 2, "Review the form")],
		});
		expect(card?.columns).toEqual([
			"Date",
			"Hours",
			"Task",
			"Project",
			"Description",
		]);
		expect(card?.rows).toEqual([
			{
				id: "0",
				cells: [
					"2026-08-10",
					"2.00h",
					"Development",
					"Project A",
					"Review the form",
				],
			},
		]);
	});

	test("the card does not promise a field that the tool drops", async () => {
		const card = await tool().preview?.(ctx(), {
			entries: [
				{
					...entry("2026-08-10", 1),
					calendarEventId: "event-1",
					meetingUrl: "https://example.com/m",
					commits: [{}],
					pullRequests: [{}],
				},
			],
		});
		expect(at(card?.rows ?? [], 0).cells.at(-1)).toBe("Work");
	});

	test("an unticked row is left out", () => {
		const first = entry("2026-08-10", 1);
		const last = entry("2026-08-12", 1);
		const kept = tool().withSelection?.(
			{ entries: [first, entry("2026-08-11", 1), last] },
			new Set(["1"]),
		);
		expect(kept?.entries).toEqual([first, last]);
	});
});
