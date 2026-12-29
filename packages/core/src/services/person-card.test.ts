import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { and, eq } from "drizzle-orm";

import { db } from "../db";
import { member, organization, user } from "../db/schema/auth";
import {
	client,
	project,
	projectMember,
	task,
	timeEntry,
} from "../db/schema/domain";
import { memberProfile } from "../db/schema/people";
import { memberWorkingHoursDay } from "../db/schema/schedule";
import { memberSlackIdentity, slackInstallation } from "../db/schema/slack";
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
		// For the holiday test. Mid-April has no US public holiday.
		country: "US",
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

describe("personCardService.listAway", () => {
	const list = (userId: string, input = {}) =>
		personCardService.listAway(ctxOf(userId), input, { now: NOW });

	test("a member sees who is away and when, without the type", async () => {
		expect(await list(PEER)).toEqual({
			from: "2026-04-16",
			to: "2026-05-16",
			away: [
				{ userId: AWAY, from: "2026-04-16", to: "2026-04-20", type: null },
			],
		});
	});

	test("an admin and the person see the type", async () => {
		for (const userId of [ADMIN, AWAY]) {
			expect((await list(userId)).away.map((r) => r.type)).toEqual([
				"Vacation",
			]);
		}
	});

	test("the order of the rows does not follow the hidden type", async () => {
		const [sick] = await db
			.insert(task)
			.values({ scope: "site", name: "Sick Leave", isAbsence: true })
			.returning();
		const taskId = present(sick, "sick task").id;
		await db.insert(timeEntry).values({
			organizationId: ORG,
			userId: PEER,
			taskId,
			date: "2026-04-16",
			durationSeconds: 8 * 3600,
		});
		try {
			// By type, Sick Leave comes before Vacation.
			expect((await list(PEER)).away.map((r) => r.userId)).toEqual([
				AWAY,
				PEER,
			]);
		} finally {
			await db.delete(timeEntry).where(eq(timeEntry.taskId, taskId));
			await db.delete(task).where(eq(task.id, taskId));
		}
	});

	test("a part of the window keeps the whole range that touches it", async () => {
		const touched = await list(PEER, { from: "2026-04-18", to: "2026-04-18" });
		expect(touched.away.map((r) => [r.from, r.to])).toEqual([
			["2026-04-16", "2026-04-20"],
		]);
		expect((await list(PEER, { from: "2026-04-21" })).away).toEqual([]);
	});

	test("a day before today or after the window is refused", async () => {
		await expect(list(ADMIN, { from: "2026-04-15" })).rejects.toThrow(
			"from 2026-04-16 to 2026-05-16 only",
		);
		await expect(list(ADMIN, { to: "2026-05-17" })).rejects.toThrow("only");
	});

	test("an archived person and a former member are left out", async () => {
		const profile = and(
			eq(memberProfile.organizationId, ORG),
			eq(memberProfile.userId, AWAY),
		);
		await db.insert(memberProfile).values({
			organizationId: ORG,
			userId: AWAY,
			archivedAt: new Date(),
		});
		expect((await list(ADMIN)).away).toEqual([]);
		await db.delete(memberProfile).where(profile);

		const left = await db
			.delete(member)
			.where(eq(member.userId, AWAY))
			.returning();
		try {
			expect((await list(ADMIN)).away).toEqual([]);
		} finally {
			await db.insert(member).values(left);
		}
	});
});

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

	test("a public holiday replaces today's working hours", async () => {
		// Memorial Day, a Monday.
		const card = await personCardService.get(ctxOf(PEER), AWAY, {
			now: new Date("2026-05-25T12:00:00Z"),
		});
		expect(card.holidayToday).not.toBeNull();
		expect(card.hoursToday).toBeNull();
	});

	test("the Slack link goes away when Slack rejects the token", async () => {
		await db.insert(slackInstallation).values({
			organizationId: ORG,
			teamId: "T1",
			botToken: "sealed",
		});
		await db
			.insert(memberSlackIdentity)
			.values({ organizationId: ORG, userId: AWAY, slackUserId: "U1" });
		const live = await personCardService.get(ctxOf(PEER), AWAY, { now: NOW });
		expect(live.slackUrl).toBe("slack://user?team=T1&id=U1");

		await db
			.update(slackInstallation)
			.set({ tokenRejectedAt: new Date() })
			.where(eq(slackInstallation.organizationId, ORG));
		const rejected = await personCardService.get(ctxOf(PEER), AWAY, {
			now: NOW,
		});
		expect(rejected.slackUrl).toBeNull();
	});

	// Last: it changes the person's week for the rest of the file.
	test("a working Saturday splits the Friday-to-Monday range", async () => {
		await db.insert(memberWorkingHoursDay).values({
			organizationId: ORG,
			userId: AWAY,
			dayOfWeek: 6,
			enabled: true,
			startTime: "09:00",
			endTime: "13:00",
		});
		const card = await personCardService.get(ctxOf(PEER), AWAY, { now: NOW });
		expect(card.away.map((r) => [r.from, r.to])).toEqual([
			["2026-04-16", "2026-04-17"],
			["2026-04-20", "2026-04-20"],
		]);
	});

	test("a person outside the organization is refused", async () => {
		await expect(
			personCardService.get(ctxOf(PEER), "u-nobody", { now: NOW }),
		).rejects.toThrow(/not a member|not in/i);
	});
});

describe("mergeAwayDays", () => {
	// April 2026: the 4th and 5th are a weekend, the 6th a holiday here.
	const dayOff = (date: string) =>
		["2026-04-04", "2026-04-05", "2026-04-06"].includes(date);

	test("joins across days off, splits on a working day", () => {
		expect(
			mergeAwayDays(
				[
					{ date: "2026-04-03", type: "Vacation" },
					{ date: "2026-04-07", type: "Vacation" },
					{ date: "2026-04-09", type: "Vacation" },
				],
				dayOff,
			),
		).toEqual([
			{ from: "2026-04-03", to: "2026-04-07", type: "Vacation" },
			{ from: "2026-04-09", to: "2026-04-09", type: "Vacation" },
		]);
	});

	test("splits on a new type, joins once the type is blanked", () => {
		const days = [
			{ date: "2026-04-02", type: "Sick Leave" },
			{ date: "2026-04-03", type: "Vacation" },
		];
		expect(mergeAwayDays(days, dayOff)).toHaveLength(2);
		expect(
			mergeAwayDays(
				days.map((d) => ({ ...d, type: null })),
				dayOff,
			),
		).toEqual([{ from: "2026-04-02", to: "2026-04-03", type: null }]);
	});
});
