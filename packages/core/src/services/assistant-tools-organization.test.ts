// The assistant's budget, share and time off reads, the removal of a person
// from a project, the client rename, and the archived ids that `unarchive`
// takes. Each one must give a caller no more than the web app does.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq, like } from "drizzle-orm";
import { z } from "zod";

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
import { monthlyHourFund } from "../db/schema/settings";
import { addDaysToKey, dayKeyInTz, startOfMonthKey } from "../lib/time";
import { at, createTestDb, present, type TestDb } from "../test/harness";
import { AccessError } from "./access.service";
import { findTool } from "./assistant-tools";
import type { Ctx } from "./types";

const ORG = "org-ast-org";
const ADMIN = "u-ast-org-admin";
const PM = "u-ast-org-pm";
const LEAD = "u-ast-org-lead";
const PLAIN = "u-ast-org-plain";
const TWIN = "u-ast-org-twin";
const PEOPLE = [ADMIN, PM, LEAD, PLAIN, TWIN];
const HOUR = 3600;

const TODAY = dayKeyInTz(new Date(), "UTC");
const MONTH = startOfMonthKey(TODAY);

const ctxOf = (userId: string): Ctx => ({ organizationId: ORG, userId });
const tool = (name: string) => present(findTool(name), `tool ${name}`);

let harness: TestDb;
let clientId = "";
let archivedClientId = "";
let archivedTaskId = "";
let fixedId = "";
let sharedId = "";
let archivedId = "";
let plainId = "";

const budget = z.object({
	from: z.string().nullable(),
	budgetHours: z.number(),
	usedHours: z.number(),
	remainingHours: z.number(),
	usedPct: z.number(),
	budgetAmount: z.string().nullable(),
	moneyUsed: z.string().nullable(),
});
const budgetOf = async (userId: string, projectId: string) => {
	const row = z
		.object({
			scope: z.string(),
			byShare: z.boolean(),
			budget: budget.nullable(),
		})
		.parse(await tool("project_budgets").run(ctxOf(userId), { projectId }));
	return (
		row.budget && { scope: row.scope, byShare: row.byShare, ...row.budget }
	);
};

const shares = z.object({
	byShare: z.boolean(),
	scope: z.string(),
	people: z.array(
		z.object({
			userId: z.string(),
			sharePct: z.number().nullable(),
			agreedHours: z.number().nullable(),
			trackedHours: z.number(),
		}),
	),
});
const sharesOf = async (userId: string, projectId: string) =>
	shares.parse(await tool("project_shares").run(ctxOf(userId), { projectId }));

const named = z.array(
	z.object({
		id: z.string(),
		name: z.string(),
		archived: z.boolean().optional(),
	}),
);

const addProject = async (
	name: string,
	values: Partial<typeof project.$inferInsert> = {},
) => {
	const rows = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name, ...values })
		.returning();
	const { id } = at(rows, 0);
	await db.insert(projectMember).values([
		{ organizationId: ORG, projectId: id, userId: PM, role: "pm" },
		{ organizationId: ORG, projectId: id, userId: LEAD, role: "team_lead" },
		{ organizationId: ORG, projectId: id, userId: PLAIN },
	]);
	return id;
};

beforeAll(async () => {
	harness = await createTestDb();
	const createdAt = new Date("2026-01-01T00:00:00.000Z");
	await db.insert(organization).values({
		id: ORG,
		name: "Tool gaps",
		slug: ORG,
		timezone: "UTC",
		createdAt,
	});
	await db.insert(user).values(
		PEOPLE.map((id) => ({
			id,
			// Two people with one name.
			name: id === TWIN ? PLAIN : id,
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
	await db.insert(monthlyHourFund).values({
		organizationId: ORG,
		year: Number(MONTH.slice(0, 4)),
		month: Number(MONTH.slice(5, 7)),
		fundSeconds: 160 * HOUR,
	});
	const clients = await db
		.insert(client)
		.values([
			{ organizationId: ORG, name: "Client One" },
			{ organizationId: ORG, name: "Client Two", archivedAt: createdAt },
		])
		.returning();
	clientId = at(clients, 0).id;
	archivedClientId = at(clients, 1).id;
	const tasks = await db
		.insert(task)
		.values([
			{ scope: "organization", organizationId: ORG, name: "Development" },
			{
				scope: "organization",
				organizationId: ORG,
				name: "Old task",
				archivedAt: createdAt,
			},
			{ scope: "site", name: "Old site task", archivedAt: createdAt },
			{
				scope: "site",
				name: "Vacation",
				isAbsence: true,
				systemKey: "vacation",
			},
		])
		.returning();
	const devId = at(tasks, 0).id;
	archivedTaskId = at(tasks, 1).id;

	fixedId = await addProject("Fixed", {
		budgetSeconds: 10 * HOUR,
		budgetAmount: "1000",
	});
	sharedId = await addProject("Shared", { budgetByPerson: true });
	archivedId = await addProject("Archived", {
		budgetSeconds: HOUR,
		status: "archived",
	});
	plainId = await addProject("No budget");
	await db.insert(projectShare).values(
		[
			{ userId: PLAIN, sharePct: 50 },
			{ userId: PM, sharePct: 25 },
		].map((row) => ({
			organizationId: ORG,
			projectId: sharedId,
			month: MONTH,
			...row,
		})),
	);
	const track = (
		userId: string,
		projectId: string | null,
		date: string,
		hours: number,
		taskId = devId,
	) => ({
		organizationId: ORG,
		userId,
		projectId,
		taskId,
		date,
		durationSeconds: hours * HOUR,
		description: "work",
	});
	const vacationId = at(tasks, 3).id;
	const tomorrow = addDaysToKey(TODAY, 1);
	await db.insert(timeEntry).values([
		track(PLAIN, fixedId, MONTH, 4),
		track(PM, fixedId, MONTH, 8),
		track(PLAIN, sharedId, MONTH, 3),
		track(PM, sharedId, MONTH, 5),
		// Not the people with a share: time off lowers their target.
		track(TWIN, null, tomorrow, 8, vacationId),
		track(LEAD, null, tomorrow, 8, vacationId),
	]);
});

afterAll(() => harness.close());

describe("project_budgets", () => {
	test("a Member reads the whole project's hours and no money", async () => {
		expect(await budgetOf(PLAIN, fixedId)).toEqual({
			scope: "project",
			byShare: false,
			// All time: the first day of the window is year 1.
			from: null,
			budgetHours: 10,
			usedHours: 12,
			remainingHours: -2,
			usedPct: 120,
			budgetAmount: null,
			moneyUsed: null,
		});
	});

	test("a PM reads the money too", async () => {
		expect(await budgetOf(PM, fixedId)).toMatchObject({
			budgetAmount: "1000.00",
			moneyUsed: "1200.00",
		});
	});

	test("on a project with shares, a Member's figures are marked as their own", async () => {
		expect(await budgetOf(PLAIN, sharedId)).toMatchObject({
			scope: "own",
			byShare: true,
			budgetHours: 80,
			usedHours: 3,
		});
		expect(await budgetOf(PM, sharedId)).toMatchObject({
			scope: "project",
			budgetHours: 120,
			usedHours: 8,
		});
	});

	test("the list has the active projects with a budget, the most used first", async () => {
		const answer = z
			.object({ projects: z.array(z.object({ project: z.string() })) })
			.parse(await tool("project_budgets").run(ctxOf(ADMIN), {}));
		expect(answer.projects.map((row) => row.project)).toEqual([
			"Fixed",
			"Shared",
		]);
	});

	test("no budget is null, and a project of others is refused", async () => {
		expect(await budgetOf(PLAIN, plainId)).toBeNull();
		await expect(budgetOf(TWIN, fixedId)).rejects.toBeInstanceOf(AccessError);
	});

	test("a person with no share still sees that the project has a budget", async () => {
		// A Team Lead without a people list does not manage the project.
		const unknown = {
			project: "Shared",
			byShare: true,
			scope: "own",
			budget: null,
		};
		const run = (args: { projectId?: string }) =>
			tool("project_budgets").run(ctxOf(LEAD), args);
		expect(await run({ projectId: sharedId })).toMatchObject(unknown);
		expect(await run({})).toMatchObject({
			projects: [{ project: "Fixed" }, unknown],
		});
	});

	test("a long list is cut between rows, and offset reads the rest", async () => {
		await db.insert(project).values(
			Array.from({ length: 60 }, (_, i) => ({
				organizationId: ORG,
				clientId,
				name: `Many ${i}`,
				budgetSeconds: HOUR,
			})),
		);
		try {
			const page = async (offset: number) =>
				z
					.object({
						total: z.number(),
						truncated: z.boolean(),
						projects: z.array(z.object({ project: z.string() })),
					})
					.parse(await tool("project_budgets").run(ctxOf(ADMIN), { offset }));
			const first = await page(0);
			expect(first.total).toBe(62);
			expect(first.truncated).toBe(true);
			const second = await page(first.projects.length);
			expect(second.truncated).toBe(false);
			const names = [...first.projects, ...second.projects].map(
				(row) => row.project,
			);
			expect(names).toHaveLength(62);
			expect(new Set(names).size).toBe(62);
		} finally {
			await db.delete(project).where(like(project.name, "Many %"));
		}
	});
});

describe("project_shares", () => {
	test("a PM reads every line, a Member only their own", async () => {
		const all = await sharesOf(PM, sharedId);
		expect(all.scope).toBe("project");
		expect(all.people.map((row) => row.userId).sort()).toEqual([PLAIN, PM]);
		expect(await sharesOf(PLAIN, sharedId)).toEqual({
			byShare: true,
			scope: "own",
			people: [
				{ userId: PLAIN, sharePct: 50, agreedHours: 80, trackedHours: 3 },
			],
		});
	});

	test("a project without shares says so", async () => {
		expect(await sharesOf(PM, fixedId)).toMatchObject({
			byShare: false,
			people: [],
		});
	});
});

describe("who_is_away", () => {
	test("names the people, with an email only where a name is shared", async () => {
		const answer = z
			.object({
				away: z.array(
					z.object({
						userId: z.string(),
						name: z.string(),
						email: z.string().nullable(),
						type: z.string().nullable(),
					}),
				),
			})
			.parse(await tool("who_is_away").run(ctxOf(TWIN), {}));
		const byId = new Map(answer.away.map((row) => [row.userId, row]));
		expect(byId.get(TWIN)).toMatchObject({
			email: `${TWIN}@example.com`,
			type: "Vacation",
		});
		expect(byId.get(LEAD)).toMatchObject({ email: null, type: null });
	});
});

describe("remove_project_member", () => {
	const remove = (caller: string, userId: string) =>
		tool("remove_project_member").run(ctxOf(caller), {
			projectId: plainId,
			userId,
		});
	const removals = () =>
		db
			.select()
			.from(auditEvent)
			.where(
				and(
					eq(auditEvent.organizationId, ORG),
					eq(auditEvent.kind, "project.member_removed"),
				),
			);

	test("asks first, and the card names the person and the project", async () => {
		expect(tool("remove_project_member").kind).toBe("destructive");
		expect(
			await tool("remove_project_member").summarize?.(ctxOf(PM), {
				projectId: plainId,
				userId: LEAD,
			}),
		).toBe(`Remove ${LEAD} from No budget`);
	});

	test("a Team Lead cannot remove a PM, and a Member removes nobody", async () => {
		await expect(remove(LEAD, PM)).rejects.toBeInstanceOf(AccessError);
		await expect(remove(PLAIN, LEAD)).rejects.toBeInstanceOf(AccessError);
	});

	test("removes once: a person who is not on the project is refused", async () => {
		await remove(LEAD, PLAIN);
		expect(await removals()).toHaveLength(1);
		await expect(remove(LEAD, PLAIN)).rejects.toThrow("not on this project");
		await expect(remove(LEAD, TWIN)).rejects.toThrow("not on this project");
		expect(await removals()).toHaveLength(1);
	});
});

describe("update_client", () => {
	const args = () => ({ clientId, name: "Client Three" });

	test("the card shows the old and the new name", async () => {
		expect(await tool("update_client").summarize?.(ctxOf(ADMIN), args())).toBe(
			'Rename the client Client One to "Client Three"',
		);
	});

	test("an Admin renames a client, a PM does not", async () => {
		await expect(
			tool("update_client").run(ctxOf(PM), args()),
		).rejects.toBeInstanceOf(AccessError);
		await tool("update_client").run(ctxOf(ADMIN), args());
		const rows = named.parse(await tool("list_clients").run(ctxOf(ADMIN), {}));
		expect(rows).toEqual([{ id: clientId, name: "Client Three" }]);
	});
});

describe("archived ids for unarchive", () => {
	const archivedIn = async (name: string, args = {}) =>
		named
			.parse(await tool(name).run(ctxOf(ADMIN), args))
			.filter((row) => row.archived)
			.map((row) => row.id);

	test("a list shows them only when asked, and marks them", async () => {
		expect(await archivedIn("list_clients")).toEqual([]);
		expect(await archivedIn("list_tasks")).toEqual([]);
		expect(await archivedIn("list_clients", { includeArchived: true })).toEqual(
			[archivedClientId],
		);
		// The archived site task stays out: `unarchive` refuses it.
		expect(await archivedIn("list_tasks", { includeArchived: true })).toEqual([
			archivedTaskId,
		]);
		expect(await archivedIn("list_projects")).toEqual([archivedId]);
	});

	test("archived tasks are for an Admin", async () => {
		await expect(
			tool("list_tasks").run(ctxOf(PM), { includeArchived: true }),
		).rejects.toBeInstanceOf(AccessError);
	});

	test("each id works in unarchive", async () => {
		for (const [kind, id] of [
			["client", archivedClientId],
			["task", archivedTaskId],
			["project", archivedId],
		]) {
			await tool("unarchive").run(ctxOf(ADMIN), {
				kind: kind ?? "",
				id: id ?? "",
			});
		}
		const all = { includeArchived: true };
		expect(await archivedIn("list_clients", all)).toEqual([]);
		expect(await archivedIn("list_tasks", all)).toEqual([]);
		expect(await archivedIn("list_projects")).toEqual([]);
	});
});
