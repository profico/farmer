// The budget meter: usage in the current window, who sees what, and the rules
// for the budget fields of a project.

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
import { createProjectInput, updateProjectInput } from "../schema/projects";
import { at, createTestDb, present, type TestDb } from "../test/harness";
import { AccessError } from "./access.service";
import { projectBudgetsService } from "./project-budgets.service";
import { projectsService } from "./projects.service";
import type { Ctx } from "./types";

const ORG = "org-budgets";
const ADMIN = "u-bud-admin";
const PM = "u-bud-pm";
const MEMBER = "u-bud-member";
const OUTSIDER = "u-bud-outsider";
const HOUR = 3600;
const NOW = new Date("2026-08-15T10:00:00.000Z");

const ctx = (userId: string): Ctx => ({ organizationId: ORG, userId });

let harness: TestDb;
let clientId: string;
let taskId: string;
const ids: Record<string, string> = {};

const addProject = async (
	key: string,
	values: Partial<typeof project.$inferInsert>,
	entries: [date: string, hours: number][],
) => {
	const [row] = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name: key, ...values })
		.returning();
	const created = present(row, key);
	ids[key] = created.id;
	await db.insert(projectMember).values(
		[
			{ userId: PM, role: "pm" as const },
			{ userId: MEMBER, role: "member" as const },
		].map((m) => ({
			organizationId: ORG,
			projectId: created.id,
			userId: m.userId,
			role: m.role,
		})),
	);
	if (entries.length === 0) return;
	await db.insert(timeEntry).values(
		entries.map(([date, hours]) => ({
			organizationId: ORG,
			userId: MEMBER,
			projectId: created.id,
			taskId,
			date,
			durationSeconds: hours * HOUR,
			description: "work",
		})),
	);
};

beforeAll(async () => {
	harness = await createTestDb();
	await db.insert(organization).values({
		id: ORG,
		name: "Budgets Org",
		slug: ORG,
		createdAt: new Date(),
	});
	await db.insert(user).values(
		[ADMIN, PM, MEMBER, OUTSIDER].map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
			emailVerified: true,
			createdAt: new Date(),
			updatedAt: new Date(),
		})),
	);
	await db.insert(member).values(
		[
			{ userId: ADMIN, role: "admin" },
			{ userId: PM, role: "member" },
			{ userId: MEMBER, role: "member" },
		].map((m) => ({
			id: `m-${m.userId}`,
			organizationId: ORG,
			userId: m.userId,
			role: m.role,
			createdAt: new Date(),
		})),
	);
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

	// An entry from 2019 shows that "total" has no earliest date.
	await addProject(
		"total",
		{
			type: "fixed_scope",
			budgetSeconds: 100 * HOUR,
			budgetAmount: "1000.00",
			startDate: "2026-01-01",
			deliveryDate: "2026-01-31",
		},
		[
			["2019-05-01", 2],
			["2026-01-10", 5],
			["2026-08-02", 3],
		],
	);
	await addProject(
		"monthly",
		{ budgetSeconds: 10 * HOUR, budgetCadence: "monthly" },
		[
			["2026-07-31", 4],
			["2026-08-01", 2],
			["2026-08-31", 1],
		],
	);
	await addProject(
		"yearlyStart",
		{
			budgetSeconds: 100 * HOUR,
			budgetCadence: "yearly",
			startDate: "2025-03-15",
		},
		[
			["2026-03-14", 2],
			["2026-03-15", 3],
			["2026-08-01", 1],
		],
	);
	await addProject(
		"yearlyCreated",
		{
			budgetSeconds: 100 * HOUR,
			budgetCadence: "yearly",
			createdAt: new Date("2025-06-20T12:00:00.000Z"),
		},
		[
			["2026-06-19", 1],
			["2026-06-20", 2],
		],
	);
	await addProject(
		"paceMonthly",
		{
			budgetSeconds: 100 * HOUR,
			budgetCadence: "monthly",
			startDate: "2026-08-01",
			deliveryDate: "2026-08-31",
		},
		[],
	);
	await addProject("totalNoStart", { budgetSeconds: 10 * HOUR }, [
		["2026-08-03", 1],
		["2026-08-12", 2],
	]);
	await addProject(
		"yearlyEdge",
		{
			budgetSeconds: 100 * HOUR,
			budgetCadence: "yearly",
			startDate: "2025-03-15",
		},
		[
			["2026-02-20", 4],
			["2026-03-15", 1],
			["2027-03-10", 2],
		],
	);
	await addProject(
		"futureStart",
		{ budgetSeconds: 10 * HOUR, startDate: "2026-12-01" },
		[["2026-08-01", 2]],
	);
	await addProject(
		"farDelivery",
		{
			budgetSeconds: 10 * HOUR,
			startDate: "2010-01-04",
			deliveryDate: "2099-01-01",
		},
		[
			["2012-03-05", 2],
			// After the cap: it joins the last period.
			["2026-08-01", 1],
		],
	);
	await addProject("noBudget", {}, [["2026-08-01", 1]]);
	await addProject(
		"over",
		{ budgetSeconds: 2 * HOUR, budgetCadence: "monthly" },
		[["2026-08-02", 3]],
	);
	await addProject(
		"pace",
		{
			budgetSeconds: 100 * HOUR,
			startDate: "2026-08-01",
			deliveryDate: "2026-08-31",
		},
		[["2026-08-02", 10]],
	);
	await addProject(
		"paceStartOnly",
		{ budgetSeconds: 100 * HOUR, startDate: "2026-08-01" },
		[],
	);
	// Nobody is assigned: a member cannot see it.
	const [stray] = await db
		.insert(project)
		.values({ organizationId: ORG, clientId, name: "stray", budgetSeconds: 1 })
		.returning();
	ids.stray = present(stray, "stray").id;
});

afterAll(async () => {
	await harness.close();
});

const usageOf = async (key: string, userId = PM) =>
	present(
		await projectBudgetsService.usage(ctx(userId), ids[key] ?? "", {
			now: NOW,
		}),
		key,
	);

describe("usage windows", () => {
	test("total counts all time up to today", async () => {
		const usage = await usageOf("total");
		expect(usage.cadence).toBe("total");
		expect(usage.usedSeconds).toBe(10 * HOUR);
		expect(usage.remainingSeconds).toBe(90 * HOUR);
		expect(usage.window).toEqual({ from: "0001-01-01", to: "2026-08-15" });
	});

	test("monthly counts the calendar month of today", async () => {
		const usage = await usageOf("monthly");
		expect(usage.usedSeconds).toBe(3 * HOUR);
		expect(usage.window).toEqual({ from: "2026-08-01", to: "2026-08-31" });
	});

	test("yearly counts from the anniversary of the start date", async () => {
		const usage = await usageOf("yearlyStart");
		expect(usage.usedSeconds).toBe(4 * HOUR);
		expect(usage.window).toEqual({ from: "2026-03-15", to: "2027-03-14" });
	});

	test("yearly with no start date counts from the creation day", async () => {
		const usage = await usageOf("yearlyCreated");
		expect(usage.usedSeconds).toBe(2 * HOUR);
		expect(usage.window).toEqual({ from: "2026-06-20", to: "2027-06-19" });
	});

	test("a project over its budget has negative remaining time", async () => {
		const usage = await usageOf("over");
		expect(usage.usedSeconds).toBe(3 * HOUR);
		expect(usage.remainingSeconds).toBe(-HOUR);
	});

	test("a project with no budget has no usage", async () => {
		expect(
			await projectBudgetsService.usage(ctx(PM), ids.noBudget ?? "", {
				now: NOW,
			}),
		).toBeNull();
	});
});

describe("pace", () => {
	test("is set for a total budget with both dates", async () => {
		// 15 of the 31 days of August have passed: 48%. 10 of 100 hours: 10%.
		expect((await usageOf("pace")).pace).toEqual({ usedPct: 10, timePct: 48 });
		// The delivery date is long past: all of the time is gone.
		expect((await usageOf("total")).pace).toEqual({
			usedPct: 10,
			timePct: 100,
		});
	});

	test("is null for a total budget without both dates", async () => {
		expect((await usageOf("paceStartOnly")).pace).toBeNull();
		expect((await usageOf("totalNoStart")).pace).toBeNull();
	});

	test("follows the window of a monthly or yearly budget", async () => {
		// 15 of 31 days: 48%. 3 of 10 hours: 30%. The dates of the row do not count.
		expect((await usageOf("monthly")).pace).toEqual({
			usedPct: 30,
			timePct: 48,
		});
		expect((await usageOf("paceMonthly")).pace).toEqual({
			usedPct: 0,
			timePct: 48,
		});
		// 15 March to 15 August is 154 of 365 days: 42%. 4 of 100 hours.
		expect((await usageOf("yearlyStart")).pace).toEqual({
			usedPct: 4,
			timePct: 42,
		});
	});
});

describe("money", () => {
	test("a PM reads the money used", async () => {
		expect((await usageOf("total", PM)).moneyUsed).toBe("100.00");
		expect((await usageOf("total", ADMIN)).moneyUsed).toBe("100.00");
	});

	test("a member reads the hours and no money", async () => {
		const usage = await usageOf("total", MEMBER);
		expect(usage.usedSeconds).toBe(10 * HOUR);
		expect(usage.moneyUsed).toBeNull();
	});

	test("a project with no amount has no money used", async () => {
		expect((await usageOf("monthly", PM)).moneyUsed).toBeNull();
	});
});

describe("access", () => {
	test("a person who cannot track on the project is refused", async () => {
		await expect(
			projectBudgetsService.usage(ctx(MEMBER), ids.stray ?? ""),
		).rejects.toBeInstanceOf(AccessError);
	});

	test("the batch holds only budgeted projects the caller may see", async () => {
		const rows = await projectBudgetsService.usageMany(ctx(MEMBER), undefined, {
			now: NOW,
		});
		const seen = rows.map((r) => r.projectId);
		expect(seen).toContain(ids.total ?? "");
		expect(seen).toContain(ids.yearlyStart ?? "");
		expect(seen).not.toContain(ids.noBudget ?? "");
		expect(seen).not.toContain(ids.stray ?? "");
		expect(rows.every((r) => r.moneyUsed === null)).toBe(true);
		const asked = await projectBudgetsService.usageMany(
			ctx(ADMIN),
			[ids.monthly ?? ""],
			{ now: NOW },
		);
		expect(at(asked, 0).usedSeconds).toBe(3 * HOUR);
	});
});

describe("series", () => {
	const seriesOf = async (key: string, userId = PM) =>
		present(
			await projectBudgetsService.series(ctx(userId), ids[key] ?? "", {
				now: NOW,
			}),
			key,
		);
	const hours = (s: { periods: { seconds: number }[] }) =>
		s.periods.map((p) => p.seconds / HOUR);

	test("a monthly budget has one period for each day of the month", async () => {
		const s = await seriesOf("monthly");
		expect(s.unit).toBe("day");
		expect(s.today).toBe("2026-08-15");
		expect(s.periods).toHaveLength(31);
		expect(at(s.periods, 0).start).toBe("2026-08-01");
		// 31 July is outside the month.
		expect(hours(s).filter((h) => h > 0)).toEqual([2, 1]);
		expect(at(s.periods, 30).seconds).toBe(HOUR);
	});

	test("a yearly budget has 12 periods from the anniversary", async () => {
		const s = await seriesOf("yearlyStart");
		expect(s.unit).toBe("month");
		expect(s.periods.map((p) => p.start).slice(0, 3)).toEqual([
			"2026-03-15",
			"2026-04-01",
			"2026-05-01",
		]);
		expect(s.periods).toHaveLength(12);
		expect(hours(s)).toEqual([3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
	});

	test("a total budget runs by week from the start date to today", async () => {
		const s = await seriesOf("total");
		expect(s.unit).toBe("week");
		expect(at(s.periods, 0).start).toBe("2026-01-01");
		// 1 January to 15 August is 227 days: 33 weeks.
		expect(s.periods).toHaveLength(33);
		// The delivery date is past: the schedule ends before the series.
		expect(s.scheduleEnd).toBe("2026-01-31");
		expect(s.end).toBe("2026-08-15");
		// The 2019 entry joins the first week, so the sum equals the usage.
		expect(at(s.periods, 0).seconds).toBe(2 * HOUR);
		expect(at(s.periods, 1).seconds).toBe(5 * HOUR);
		expect(at(s.periods, 30).seconds).toBe(3 * HOUR);
		expect(s.periods.reduce((a, p) => a + p.seconds, 0)).toBe(10 * HOUR);
	});

	test("a total budget with no start date begins on the first tracked day", async () => {
		const s = await seriesOf("totalNoStart");
		expect(at(s.periods, 0).start).toBe("2026-08-03");
		expect(hours(s)).toEqual([1, 2]);
	});

	test("a delivery date in the future sets the end", async () => {
		const s = await seriesOf("pace");
		// 1 to 31 August: 5 weeks.
		expect(s.periods).toHaveLength(5);
		expect(hours(s)).toEqual([10, 0, 0, 0, 0]);
	});

	test("the last yearly period runs to the end of the window", async () => {
		const s = await seriesOf("yearlyEdge");
		expect(s.end).toBe("2027-03-14");
		expect(s.periods).toHaveLength(12);
		// 20 Feb 2026 is the old window. 10 March 2027 joins the last period.
		expect(hours(s)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
	});

	test("a start date in the future still gives one period", async () => {
		const s = await seriesOf("futureStart");
		expect(s.periods).toHaveLength(1);
		expect(at(s.periods, 0).start).toBe("2026-12-01");
		expect(s.periods.reduce((a, p) => a + p.seconds, 0)).toBe(2 * HOUR);
	});

	test("a far delivery date is capped at 520 weeks", async () => {
		const s = await seriesOf("farDelivery");
		expect(s.periods).toHaveLength(520);
		expect(at(s.periods, 519).seconds).toBe(HOUR);
		const total = s.periods.reduce((a, p) => a + p.seconds, 0);
		expect(total).toBe((await usageOf("farDelivery")).usedSeconds);
	});

	test("a project with no budget has no series", async () => {
		expect(
			await projectBudgetsService.series(ctx(PM), ids.noBudget ?? "", {
				now: NOW,
			}),
		).toBeNull();
	});

	test("a caller who may not track on the project is refused", async () => {
		await expect(
			projectBudgetsService.series(ctx(MEMBER), ids.stray ?? ""),
		).rejects.toBeInstanceOf(AccessError);
	});
});

describe("the budget fields of a project", () => {
	const base = { name: "P", clientId: "00000000-0000-4000-8000-000000000000" };

	test("any type may carry an hours budget and a cadence", () => {
		for (const type of [
			"product_team",
			"fixed_scope",
			"hourly",
			"maintenance",
			"internal",
		] as const) {
			const parsed = createProjectInput.safeParse({
				...base,
				type,
				budgetHours: 40,
				budgetCadence: "monthly",
			});
			expect(parsed.success).toBe(true);
		}
	});

	test("any type may carry a budget amount and an hourly price", () => {
		for (const type of ["hourly", "fixed_scope", "internal"] as const) {
			expect(
				createProjectInput.safeParse({
					...base,
					type,
					budgetAmount: "100.00",
					hourlyPrice: "50.00",
				}).success,
			).toBe(true);
		}
		expect(
			updateProjectInput.safeParse({
				projectId: "00000000-0000-4000-8000-000000000000",
				budgetAmount: "100.00",
			}).success,
		).toBe(true);
	});

	test("a delivery date before the start date is refused on a total budget", () => {
		const dates = { startDate: "2026-05-10", deliveryDate: "2026-05-09" };
		expect(
			createProjectInput.safeParse({
				...base,
				budgetCadence: "total",
				...dates,
			}).success,
		).toBe(false);
		expect(
			createProjectInput.safeParse({
				...base,
				type: "product_team",
				...dates,
			}).success,
		).toBe(true);
	});

	test("create refuses the dates on a total budget, not on a monthly preset", async () => {
		const dates = { startDate: "2026-05-10", deliveryDate: "2026-05-09" };
		await expect(
			projectsService.create(ctx(ADMIN), {
				name: "Total",
				clientId,
				type: "maintenance",
				budgetCadence: "total",
				...dates,
			}),
		).rejects.toThrow("before the start date");
		const created = await projectsService.create(ctx(ADMIN), {
			name: "Retainer",
			clientId,
			type: "product_team",
			...dates,
		});
		expect(created.budgetCadence).toBe("monthly");
	});

	test("an update with both dates passes on a yearly project", async () => {
		const patch = {
			projectId: ids.yearlyStart ?? "",
			startDate: "2025-03-15",
			deliveryDate: "2025-01-01",
		};
		expect(updateProjectInput.safeParse(patch).success).toBe(true);
		await projectsService.update(ctx(ADMIN), patch);
		await projectsService.update(ctx(ADMIN), {
			projectId: patch.projectId,
			deliveryDate: null,
		});
	});

	test("an update refuses a delivery date before the stored start date", async () => {
		await expect(
			projectsService.update(ctx(ADMIN), {
				projectId: ids.total ?? "",
				deliveryDate: "2025-01-01",
			}),
		).rejects.toThrow("before the start date");
	});

	test("an update leaves the delivery date unchecked on a yearly budget", async () => {
		const projectId = ids.yearlyStart ?? "";
		await projectsService.update(ctx(ADMIN), {
			projectId,
			deliveryDate: "2025-01-01",
		});
		await projectsService.update(ctx(ADMIN), { projectId, deliveryDate: null });
	});

	test("an update sets the hours budget with no type", async () => {
		const updated = await projectsService.update(ctx(ADMIN), {
			projectId: ids.noBudget ?? "",
			budgetHours: 12,
			budgetCadence: "yearly",
			startDate: "2026-02-01",
		});
		expect(updated.budgetSeconds).toBe(12 * HOUR);
		expect(updated.budgetCadence).toBe("yearly");
		expect(updated.startDate).toBe("2026-02-01");
	});

	test("create writes the new fields", async () => {
		const created = await projectsService.create(ctx(ADMIN), {
			name: "New",
			clientId,
			type: "maintenance",
			budgetHours: 8,
			budgetCadence: "monthly",
			startDate: "2026-03-01",
			deliveryDate: "2026-09-01",
		});
		expect([
			created.budgetSeconds,
			created.budgetCadence,
			created.startDate,
			created.deliveryDate,
		]).toEqual([8 * HOUR, "monthly", "2026-03-01", "2026-09-01"]);
	});
});
