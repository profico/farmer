import {
	and,
	eq,
	exists,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	type SQL,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { db } from "../db";
import {
	type AbsenceIoCounts,
	type AbsenceIoReasonInfo,
	type AbsenceIoRunState,
	absenceIoConnection,
	absenceIoReason,
} from "../db/schema/absence";
import { organization } from "../db/schema/auth";
import { task, timeEntry } from "../db/schema/domain";
import { orgSettings } from "../db/schema/settings";
import {
	AbsenceIoError,
	type AbsenceIoCredentials,
} from "../lib/absence-client";
import { groupNotices, noticeText } from "../lib/absence-sync-notice";
import {
	type AbsenceSyncPlan,
	type HistoryRow,
	type PlanAbsence,
	type PlanInput,
	type SyncedRow,
	dayKey,
	historyCheck,
	planAbsenceSync,
	recheckPlan,
} from "../lib/absence-sync-plan";
import { loggableError } from "../lib/loggable-error";
import { openAndHeal, sealSecret } from "../lib/secret-box";
import {
	addDaysToKey,
	dayKeyInTz,
	endOfMonthKey,
	startOfMonthKey,
} from "../lib/time";
import { UserFacingError } from "../lib/user-facing-error";
import { absenceDaySeconds, type WorkingHoursDay } from "../lib/working-day";
import {
	type ConnectAbsenceIoInput,
	type UpdateAbsenceIoReasonsInput,
	type UpdateAbsenceIoSettingsInput,
} from "../schema/absence-io";
import { diffFields, recordAudit } from "./audit";
import {
	ctxDb,
	ctxMemo,
	ctxTimezone,
	personCtx,
	requireAdmin,
	withCtxTx,
} from "./context";
import { recomputeDayFill } from "./day-fill";
import { holidaysService } from "./holidays.service";
import { takeBackMeetings } from "./meeting-take-back";
import { membersService } from "./members.service";
import { notify } from "./notify";
import { orgSettingsService } from "./org-settings.service";
import { absenceSource } from "./ports";
import type { Ctx } from "./types";
import { workingHoursService } from "./working-hours.service";

// Pulls approved absence from absence.io and books it as time entries. One
// direction only: Farmer never writes to absence.io. Read
// `docs/domains/integrations.md` before you change it.
//
// The planner is pure (`lib/absence-sync-plan.ts`). This file reads, calls it,
// and applies the answer in one transaction. Any failure while reading ends the
// pass with no write: an unknown answer is never read as "nothing is off".
//
// Exempt from `lib/automation-window.ts`: a future day is booked at once. A day
// under `automationLockedThrough` is still never touched; it is held back and
// reported.

/** A fixed text, so a repeat is not a new error. The counts are in the state. */
const BREAKER_ERROR =
	'Sync paused: it would remove most of the synced days. Nothing was written. Use "Sync now" on the card to confirm.';
const BREAKER_MIN_ROWS = 5;

const WINDOW_DAYS = 400;
const HISTORY_DAYS = 365;
const CHUNK = 500;

type Connection = typeof absenceIoConnection.$inferSelect;

export type SyncResult =
	| {
			ok: true;
			dryRun: boolean;
			plan: AbsenceSyncPlan;
			counts: AbsenceIoCounts;
			/** Only a dry run reads the history. */
			history: HistoryRow[] | null;
	  }
	/** `quiet`: an error the last pass had too, so the job reports it once. */
	| { ok: false; error: string; quiet?: boolean };

const chunks = <T>(items: T[]): T[][] => {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += CHUNK)
		out.push(items.slice(i, i + CHUNK));
	return out;
};

const countsOf = (plan: AbsenceSyncPlan): AbsenceIoCounts => ({
	added: plan.add.length,
	changed: plan.change.length,
	removed: plan.remove.length,
	replaced: plan.replaceManual.length,
	heldBack: plan.heldBack.length,
	unmatched: plan.unmatched.length,
});

const readConnection = (ctx: Ctx) =>
	ctxDb(ctx).query.absenceIoConnection.findFirst({
		where: eq(absenceIoConnection.organizationId, ctx.organizationId),
	});

const requireConnection = async (ctx: Ctx): Promise<Connection> => {
	const row = await readConnection(ctx);
	if (!row) throw new UserFacingError("absence.io is not connected");
	return row;
};

/** The key as stored, or null when it does not decrypt (reconnect fixes it). */
const openCredentials = async (
	row: Connection,
): Promise<AbsenceIoCredentials | null> => {
	const key = await openAndHeal(
		row.apiKey,
		async (sealed) => {
			await db
				.update(absenceIoConnection)
				.set({ apiKey: sealed })
				.where(
					and(
						eq(absenceIoConnection.id, row.id),
						eq(absenceIoConnection.apiKey, row.apiKey),
					),
				);
		},
		"an absence.io key",
	);
	return key === null ? null : { keyId: row.keyId, key };
};

/** The first day of the first month that automation may still write to. */
const defaultSyncStart = async (ctx: Ctx, today: string): Promise<string> => {
	const { automationLockedThrough } = await orgSettingsService.get(ctx);
	if (!automationLockedThrough) return startOfMonthKey(today);
	const next = addDaysToKey(automationLockedThrough, 1);
	return next.endsWith("-01") ? next : addDaysToKey(endOfMonthKey(next), 1);
};

const mappedReasons = async (ctx: Ctx) => {
	const rows = await ctxDb(ctx).query.absenceIoReason.findMany({
		where: eq(absenceIoReason.organizationId, ctx.organizationId),
	});
	const map = new Map<string, { taskId: string; note: string }>();
	for (const row of rows) {
		if (row.taskId)
			map.set(row.reasonId, { taskId: row.taskId, note: row.note });
	}
	return map;
};

const toPlanAbsences = (
	rows: Awaited<ReturnType<ReturnType<typeof absenceSource>["listAbsences"]>>,
): PlanAbsence[] =>
	rows.map((row) => ({
		id: row._id,
		reasonId: row.reasonId,
		userRef: row.assignedToId,
		days: row.days,
	}));

/** Everything one pass reads from absence.io. Throws on any failure. */
const readRemote = async (
	credentials: AbsenceIoCredentials,
	query: {
		reasonIds: string[];
		syncStart: string;
		windowEnd: string;
		withHistory: boolean;
	},
) => {
	const source = absenceSource();
	const users = await source.listUsers(credentials);
	const absences = await source.listAbsences(credentials, {
		reasonIds: query.reasonIds,
		from: query.syncStart,
		to: query.windowEnd,
	});
	const history = query.withHistory
		? await source.listAbsences(credentials, {
				reasonIds: query.reasonIds,
				from: addDaysToKey(query.syncStart, -HISTORY_DAYS),
				to: addDaysToKey(query.syncStart, -1),
			})
		: [];
	return {
		users,
		absences: toPlanAbsences(absences),
		history: toPlanAbsences(history),
	};
};

/** The company holiday set. A failure keeps the old cache; it is not fatal. */
const readHolidays = async (
	credentials: AbsenceIoCredentials,
	users: { holidayIds: string[] }[],
) => {
	const ids = [...new Set(users.flatMap((user) => user.holidayIds))];
	// Nobody has a holiday set: that says nothing about the old cache.
	if (ids.length === 0) return null;
	try {
		const holidays = await absenceSource().listHolidays(credentials, ids);
		const byDate = new Map<string, string>();
		for (const holiday of holidays) {
			for (const date of holiday.dates) {
				const key = date.slice(0, 10);
				if (!byDate.has(key)) byDate.set(key, holiday.name);
			}
		}
		return [...byDate]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([date, name]) => ({ date, name }));
	} catch (error) {
		console.error("[absence-io] could not read the holidays", {
			error: loggableError(error),
		});
		return null;
	}
};

const readLocal = async (ctx: Ctx, from: string, to: string) => {
	const client = ctxDb(ctx);
	const inRange = and(gte(timeEntry.date, from), lte(timeEntry.date, to));
	const inOrg = and(eq(timeEntry.organizationId, ctx.organizationId), inRange);
	const synced = await client
		.select({
			id: timeEntry.id,
			userId: timeEntry.userId,
			date: timeEntry.date,
			absenceIoId: timeEntry.absenceIoId,
			taskId: timeEntry.taskId,
			description: timeEntry.description,
			durationSeconds: timeEntry.durationSeconds,
		})
		.from(timeEntry)
		.where(and(inOrg, isNotNull(timeEntry.absenceIoId)));
	const manualAbsence = await client
		.select({
			id: timeEntry.id,
			userId: timeEntry.userId,
			date: timeEntry.date,
		})
		.from(timeEntry)
		.innerJoin(task, eq(timeEntry.taskId, task.id))
		.where(and(inOrg, eq(task.isAbsence, true), isNull(timeEntry.absenceIoId)));
	return {
		synced: synced.flatMap((row) =>
			row.absenceIoId ? [{ ...row, absenceIoId: row.absenceIoId }] : [],
		),
		manualAbsence,
		workedSeconds: await readWorked(ctx, inRange),
	};
};

/** Seconds of worked time by `userId|date`: every non-fill claim that is not
 *  absence, as `assertDayHasRoom` counts it. */
const readWorked = async (ctx: Ctx, where: SQL | undefined) => {
	const worked = await ctxDb(ctx)
		.select({
			userId: timeEntry.userId,
			date: timeEntry.date,
			seconds: sql<string>`sum(${timeEntry.durationSeconds})`,
		})
		.from(timeEntry)
		.innerJoin(task, eq(timeEntry.taskId, task.id))
		.where(
			and(
				eq(timeEntry.organizationId, ctx.organizationId),
				where,
				eq(task.isAbsence, false),
				eq(timeEntry.fillsDay, false),
			),
		)
		.groupBy(timeEntry.userId, timeEntry.date);
	return new Map(
		worked.map((row) => [dayKey(row.userId, row.date), Number(row.seconds)]),
	);
};

/** What the plan must hold against, read inside the apply transaction. */
const readFresh = async (tx: Ctx, plan: AbsenceSyncPlan) => {
	const settings = await ctxDb(tx).query.orgSettings.findFirst({
		where: eq(orgSettings.organizationId, tx.organizationId),
		columns: { automationLockedThrough: true },
	});
	const wants = [...plan.add, ...plan.change];
	const dates = wants.map((want) => want.date).sort();
	const first = dates[0];
	const last = dates.at(-1);
	return {
		lockedThrough: settings?.automationLockedThrough ?? null,
		workedSeconds:
			first && last
				? await readWorked(
						tx,
						and(
							inArray(timeEntry.userId, [
								...new Set(wants.map((w) => w.userId)),
							]),
							gte(timeEntry.date, first),
							lte(timeEntry.date, last),
						),
					)
				: new Map<string, number>(),
	};
};

const memberLookup = async (ctx: Ctx) => {
	const { members } = await membersService.roster(ctx);
	const byEmail = new Map<string, string>();
	for (const entry of members) {
		if (entry.user.email)
			byEmail.set(entry.user.email.toLowerCase(), entry.userId);
	}
	return byEmail;
};

/** The whole-day booking length of each matched person, by date. */
const daySecondsLookup = async (
	ctx: Ctx,
	people: Set<string>,
	range: { from: string; to: string },
	tz: string,
) => {
	const holidays = await holidaysService.holidaySetForRange(
		ctx,
		range.from,
		range.to,
	);
	const hours = new Map<string, WorkingHoursDay[]>();
	for (const userId of people) {
		hours.set(userId, await workingHoursService.list(personCtx(ctx, userId)));
	}
	return (userId: string, date: string) =>
		absenceDaySeconds(hours.get(userId) ?? [], date, tz, holidays);
};

const affectedDays = (plan: AbsenceSyncPlan) => {
	const days = new Map<string, { userId: string; date: string }>();
	for (const row of [
		...plan.add,
		...plan.change,
		...plan.remove,
		...plan.replaceManual,
	]) {
		days.set(dayKey(row.userId, row.date), {
			userId: row.userId,
			date: row.date,
		});
	}
	return [...days.values()];
};

const addKey = (row: { userId: string; date: string; absenceIoId: string }) =>
	`${dayKey(row.userId, row.date)}|${row.absenceIoId}`;

/** The writes of one plan. Deletes first, so a re-keyed row cannot collide.
 *  Returns only what changed a row: a stale plan (another pass got there
 *  first) writes nothing, and must not be counted, audited or told. */
const applyPlan = async (
	tx: Ctx,
	plan: AbsenceSyncPlan,
	tz: string,
): Promise<AbsenceSyncPlan> => {
	const client = ctxDb(tx);
	const deleted = new Set<string>();
	const gone = [...plan.remove, ...plan.replaceManual].map((row) => row.id);
	for (const ids of chunks(gone)) {
		const rows = await client
			.delete(timeEntry)
			.where(
				and(
					eq(timeEntry.organizationId, tx.organizationId),
					inArray(timeEntry.id, ids),
				),
			)
			.returning({ id: timeEntry.id });
		for (const row of rows) deleted.add(row.id);
	}
	const changed: typeof plan.change = [];
	for (const row of plan.change) {
		const updated = await client
			.update(timeEntry)
			.set({
				absenceIoId: row.absenceIoId,
				taskId: row.taskId,
				description: row.description,
				durationSeconds: row.durationSeconds,
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(timeEntry.organizationId, tx.organizationId),
					eq(timeEntry.id, row.id),
				),
			)
			.returning({ id: timeEntry.id });
		if (updated.length > 0) changed.push(row);
	}
	const inserted = new Set<string>();
	for (const rows of chunks(plan.add)) {
		// A row that a pass wrote since this plan was read is the same row.
		const made = await client
			.insert(timeEntry)
			.values(
				rows.map((row) => ({
					organizationId: tx.organizationId,
					userId: row.userId,
					date: row.date,
					projectId: null,
					taskId: row.taskId,
					description: row.description,
					durationSeconds: row.durationSeconds,
					absenceIoId: row.absenceIoId,
				})),
			)
			.onConflictDoNothing()
			.returning({
				userId: timeEntry.userId,
				date: timeEntry.date,
				absenceIoId: timeEntry.absenceIoId,
			});
		for (const row of made) {
			if (row.absenceIoId)
				inserted.add(addKey({ ...row, absenceIoId: row.absenceIoId }));
		}
	}
	const applied: AbsenceSyncPlan = {
		...plan,
		add: plan.add.filter((row) => inserted.has(addKey(row))),
		change: changed,
		remove: plan.remove.filter((row) => deleted.has(row.id)),
		replaceManual: plan.replaceManual.filter((row) => deleted.has(row.id)),
	};
	// The person's rest-of-day block gives way to the absence, or takes the
	// freed hours back.
	for (const day of affectedDays(applied)) {
		await recomputeDayFill(personCtx(tx, day.userId), day.date, tz);
	}
	return applied;
};

/** A synced day books the whole day, so a calendar meeting on it counts twice.
 *  Takes back the meetings under every synced day of the window, not only the
 *  days this pass wrote: a meeting can land after the absence did. */
const takeBackMeetingsUnderAbsence = async (
	tx: Ctx,
	range: { from: string; to: string; lockedThrough: string | null },
	tz: string,
) => {
	const synced = alias(timeEntry, "synced");
	const from =
		range.lockedThrough && range.lockedThrough >= range.from
			? addDaysToKey(range.lockedThrough, 1)
			: range.from;
	const removed = await takeBackMeetings(
		tx,
		and(
			gte(timeEntry.date, from),
			lte(timeEntry.date, range.to),
			exists(
				ctxDb(tx)
					.select({ one: sql`1` })
					.from(synced)
					.where(
						and(
							eq(synced.organizationId, timeEntry.organizationId),
							eq(synced.userId, timeEntry.userId),
							eq(synced.date, timeEntry.date),
							isNotNull(synced.absenceIoId),
						),
					),
			),
		),
	);
	const days = new Map(
		removed.map((row) => [dayKey(row.userId, row.date), row]),
	);
	for (const day of days.values()) {
		await recomputeDayFill(personCtx(tx, day.userId), day.date, tz);
	}
};

const recordPass = (ctx: Ctx, row: Connection, counts: AbsenceIoCounts) =>
	recordAudit(ctx, {
		kind: "absence_io.synced",
		target: { type: "absence_io", id: row.id, label: "absence.io" },
		details: { ...counts },
	});

const failMessage = (error: Error): string => {
	if (error instanceof AbsenceIoError) return error.message;
	console.error("[absence-io] the pass failed", {
		error: loggableError(error),
	});
	return "The sync failed";
};

/** A pass that could not read: nothing is written but the state. */
const recordFailure = async (
	ctx: Ctx,
	row: Connection,
	error: string,
	state?: AbsenceIoRunState,
) => {
	await db
		.update(absenceIoConnection)
		.set({
			lastRunAt: new Date(),
			lastError: error,
			updatedAt: new Date(),
			// Undefined leaves the column as it is.
			lastCounts: state,
		})
		.where(eq(absenceIoConnection.id, row.id));
	// One audit row per new error, not one per retry.
	if (row.lastError !== error) {
		await recordAudit(ctx, {
			kind: "absence_io.sync_failed",
			target: { type: "absence_io", id: row.id, label: "absence.io" },
			details: { error },
		});
	}
};

/** End a pass with an error. A dry run records nothing. */
const failPass = async (
	ctx: Ctx,
	row: Connection,
	dryRun: boolean,
	error: string,
): Promise<{ ok: false; error: string }> => {
	if (!dryRun) await recordFailure(ctx, row, error);
	return { ok: false, error };
};

/** Run one step of a pass. A throw ends the pass through `failPass`. */
const guardPass = async <T>(
	ctx: Ctx,
	row: Connection,
	dryRun: boolean,
	step: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
	try {
		return { ok: true, value: await step() };
	} catch (error) {
		return failPass(
			ctx,
			row,
			dryRun,
			failMessage(error instanceof Error ? error : new Error("non-error")),
		);
	}
};

type PassContext = {
	row: Connection;
	credentials: AbsenceIoCredentials;
	tz: string;
	today: string;
	windowEnd: string;
};

/** Read both sides and plan. Throws when absence.io cannot be read in full. */
const planPass = async (ctx: Ctx, pass: PassContext, withHistory: boolean) => {
	const reasons = await mappedReasons(ctx);
	const { syncStart } = pass.row;
	const remote = await readRemote(pass.credentials, {
		reasonIds: [...reasons.keys()],
		syncStart,
		windowEnd: pass.windowEnd,
		withHistory,
	});
	const userIdByEmail = await memberLookup(ctx);
	const emailByUserRef = new Map(
		remote.users.flatMap((user) =>
			user.email ? [[user._id, user.email] as const] : [],
		),
	);
	const local = await readLocal(ctx, syncStart, pass.windowEnd);
	const people = new Set<string>();
	for (const absence of remote.absences) {
		const email = emailByUserRef.get(absence.userRef)?.toLowerCase();
		const userId = email ? userIdByEmail.get(email) : undefined;
		if (userId) people.add(userId);
	}
	const input: PlanInput = {
		absences: remote.absences,
		emailByUserRef,
		reasons,
		userIdByEmail,
		daySeconds: await daySecondsLookup(
			ctx,
			people,
			{ from: syncStart, to: pass.windowEnd },
			pass.tz,
		),
		...local,
		lockedThrough: (await orgSettingsService.get(ctx)).automationLockedThrough,
		syncStart,
		windowEnd: pass.windowEnd,
	};
	const history = withHistory
		? historyCheck({
				absences: remote.history,
				emailByUserRef,
				reasons,
				userIdByEmail,
				syncStart,
				farmerAbsence: await readFarmerHistory(ctx, syncStart),
			})
		: null;
	return {
		plan: planAbsenceSync(input),
		history,
		users: remote.users,
		synced: local.synced,
	};
};

const readFarmerHistory = (ctx: Ctx, syncStart: string) =>
	ctxDb(ctx)
		.select({ userId: timeEntry.userId, date: timeEntry.date })
		.from(timeEntry)
		.innerJoin(task, eq(timeEntry.taskId, task.id))
		.where(
			and(
				eq(timeEntry.organizationId, ctx.organizationId),
				eq(task.isAbsence, true),
				gte(timeEntry.date, addDaysToKey(syncStart, -HISTORY_DAYS)),
				lte(timeEntry.date, addDaysToKey(syncStart, -1)),
			),
		);

/** A good pass: the counts replace the old state, flags included. */
const settleState = (plan: AbsenceSyncPlan) => ({
	lastRunAt: new Date(),
	lastCounts: countsOf(plan),
	lastError: null,
	unmatched: plan.unmatched,
	heldBack: plan.heldBack,
	updatedAt: new Date(),
});

const ZERO_COUNTS: AbsenceIoCounts = {
	added: 0,
	changed: 0,
	removed: 0,
	replaced: 0,
	heldBack: 0,
	unmatched: 0,
};

/** The connection and its key, or the failure that stops the pass. */
const startPass = async (
	ctx: Ctx,
	dryRun: boolean,
	now: Date,
): Promise<{ ok: true; pass: PassContext } | { ok: false; error: string }> => {
	const row = await readConnection(ctx);
	if (!row) return { ok: false, error: "absence.io is not connected" };
	const credentials = await openCredentials(row);
	if (!credentials) {
		const error = "The absence.io key cannot be read. Connect again.";
		if (!dryRun) await recordFailure(ctx, row, error);
		return { ok: false, error };
	}
	const tz = await ctxTimezone(ctx);
	const today = dayKeyInTz(now, tz);
	return {
		ok: true,
		pass: {
			row,
			credentials,
			tz,
			today,
			windowEnd: addDaysToKey(today, WINDOW_DAYS),
		},
	};
};

/** One pass at a time for an organization: "Sync now" and the job wait for
 *  each other. Held until the transaction ends. */
const lockOrganization = async (tx: Ctx) => {
	const key = `absence-io:${tx.organizationId}`;
	await ctxDb(tx).execute(
		sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
	);
};

/** The pass would remove most of what it synced before: a wrong map or a
 *  wrong read looks like this, so it waits for a person to confirm. */
const breakerCheck = (
	plan: AbsenceSyncPlan,
	synced: SyncedRow[],
	confirmed = false,
) => {
	const removing = plan.remove.length;
	if (
		confirmed ||
		removing <= BREAKER_MIN_ROWS ||
		removing * 2 <= synced.length
	) {
		return null;
	}
	return { removing, of: synced.length };
};

/** Stop the pass for a confirmation. The flag lives in the state, apart from
 *  the error, so a later transient error does not clear it. `quiet` marks a
 *  repeat, which the job does not report again. */
const pauseForConfirm = async (
	ctx: Ctx,
	row: Connection,
	pending: { removing: number; of: number },
): Promise<SyncResult> => {
	await recordFailure(ctx, row, BREAKER_ERROR, {
		...(row.lastCounts ?? ZERO_COUNTS),
		pendingRemoval: pending,
	});
	return {
		ok: false,
		error: BREAKER_ERROR,
		quiet: row.lastError === BREAKER_ERROR,
	};
};

/** The holiday set alone, for a pass that reads nothing else. */
const holidaysOnly = async (pass: PassContext) => {
	try {
		const users = await absenceSource().listUsers(pass.credentials);
		return await readHolidays(pass.credentials, users);
	} catch (error) {
		console.error("[absence-io] could not read the users for the holidays", {
			error: loggableError(error),
		});
		return null;
	}
};

const EMPTY_PLAN: AbsenceSyncPlan = {
	add: [],
	change: [],
	remove: [],
	replaceManual: [],
	heldBack: [],
	unmatched: [],
};

/** No reason is mapped. That is not an error: a workspace may use absence.io
 *  for its holidays only. Nothing is booked or removed, the holiday set still
 *  refreshes, and the state says when synced rows stay locked as they are. */
const skipUnmapped = async (
	ctx: Ctx,
	pass: PassContext,
	dryRun: boolean,
): Promise<SyncResult> => {
	const result: SyncResult = {
		ok: true,
		dryRun,
		plan: EMPTY_PLAN,
		counts: ZERO_COUNTS,
		history: null,
	};
	if (dryRun) return result;
	const holidays = await holidaysOnly(pass);
	const kept = await ctxDb(ctx)
		.select({ id: timeEntry.id })
		.from(timeEntry)
		.where(
			and(
				eq(timeEntry.organizationId, ctx.organizationId),
				isNotNull(timeEntry.absenceIoId),
				gte(timeEntry.date, pass.row.syncStart),
			),
		)
		.limit(1);
	await db
		.update(absenceIoConnection)
		.set({
			lastRunAt: new Date(),
			lastError: null,
			lastCounts: { ...ZERO_COUNTS, unmapped: kept.length > 0 },
			updatedAt: new Date(),
			holidays: holidays ?? pass.row.holidays,
			holidaysFetchedAt: holidays ? new Date() : pass.row.holidaysFetchedAt,
		})
		.where(eq(absenceIoConnection.id, pass.row.id));
	ctxMemo(ctx).holidayCalendar = undefined;
	return result;
};

/** The writes of a good pass and its state, in one transaction. Returns the
 *  plan that changed rows: a day that no longer fits, or that another pass
 *  wrote already, is not in it. */
const commitPass = (
	ctx: Ctx,
	pass: PassContext,
	done: {
		plan: AbsenceSyncPlan;
		holidays: { date: string; name: string }[] | null;
	},
) =>
	withCtxTx(ctx, async (tx) => {
		await lockOrganization(tx);
		// The holiday set first: the day fill below reads it.
		if (done.holidays) {
			await ctxDb(tx)
				.update(absenceIoConnection)
				.set({ holidays: done.holidays, holidaysFetchedAt: new Date() })
				.where(eq(absenceIoConnection.id, pass.row.id));
		}
		const fresh = await readFresh(tx, done.plan);
		const plan = await applyPlan(tx, recheckPlan(done.plan, fresh), pass.tz);
		await takeBackMeetingsUnderAbsence(
			tx,
			{
				from: pass.row.syncStart,
				to: pass.windowEnd,
				lockedThrough: fresh.lockedThrough,
			},
			pass.tz,
		);
		const counts = countsOf(plan);
		await ctxDb(tx)
			.update(absenceIoConnection)
			.set(settleState(plan))
			.where(eq(absenceIoConnection.id, pass.row.id));
		const { added, changed, removed, replaced } = counts;
		// An unchanged pass writes no row; there is nothing to say.
		if (added + changed + removed + replaced > 0) {
			await recordPass(tx, pass.row, counts);
		}
		return { plan, counts };
	});

/** Tell each person whose absence days the pass added or removed, once. The
 *  pass is committed already, so a failure here is logged and nothing else. */
const notifyPeople = async (
	ctx: Ctx,
	plan: AbsenceSyncPlan,
	synced: SyncedRow[],
) => {
	const taskOfRow = new Map(synced.map((row) => [row.id, row.taskId]));
	const notices = groupNotices({
		replaced: plan.replaceManual,
		added: plan.add,
		removed: plan.remove.flatMap((row) => {
			const taskId = taskOfRow.get(row.id);
			return taskId ? [{ userId: row.userId, taskId }] : [];
		}),
	});
	if (notices.size === 0) return;
	try {
		const taskIds = [
			...new Set(
				[...notices.values()].flatMap((notice) => [
					...notice.added.keys(),
					...notice.removed.keys(),
				]),
			),
		];
		const [tasks, org] = await Promise.all([
			taskIds.length === 0
				? []
				: db.query.task.findMany({
						where: inArray(task.id, taskIds),
						columns: { id: true, name: true },
					}),
			db.query.organization.findFirst({
				where: eq(organization.id, ctx.organizationId),
				columns: { slug: true },
			}),
		]);
		const names = new Map(tasks.map((row) => [row.id, row.name]));
		for (const [userId, notice] of notices) {
			await notify(
				{ organizationId: ctx.organizationId, userId },
				{
					kind: "absence-synced",
					title: "Your time off changed",
					body: noticeText(notice, (id) => names.get(id) ?? "time off"),
					url: org ? `/${org.slug}/time` : undefined,
					tag: "absence-synced",
				},
			);
		}
	} catch (error) {
		console.error("[absence-io] could not tell people about the pass", {
			organizationId: ctx.organizationId,
			error: loggableError(error),
		});
	}
};

const assertAbsenceTasks = async (ctx: Ctx, taskIds: string[]) => {
	if (taskIds.length === 0) return;
	const rows = await db.query.task.findMany({
		where: and(inArray(task.id, taskIds), eq(task.isAbsence, true)),
		columns: { id: true, organizationId: true, archivedAt: true },
	});
	const ok = new Set(
		rows
			.filter(
				(row) =>
					row.archivedAt === null &&
					(row.organizationId === null ||
						row.organizationId === ctx.organizationId),
			)
			.map((row) => row.id),
	);
	if (taskIds.some((id) => !ok.has(id))) {
		throw new UserFacingError("Choose an absence task of this workspace");
	}
};

export const absenceIoService = {
	/** Whether the workspace has a connection, and what manual absence does
	 *  then. For any member: the Book time off screen reads it. */
	policy: async (ctx: Ctx) => {
		const row = await db.query.absenceIoConnection.findFirst({
			where: eq(absenceIoConnection.organizationId, ctx.organizationId),
			columns: { manualMode: true },
		});
		return { connected: Boolean(row), manualMode: row?.manualMode ?? null };
	},

	/** The organizations the scheduler job runs for, the longest waiting first. */
	connectedOrganizationIds: async (): Promise<string[]> => {
		const rows = await db
			.select({ id: absenceIoConnection.organizationId })
			.from(absenceIoConnection)
			.orderBy(sql`${absenceIoConnection.lastRunAt} asc nulls first`);
		return rows.map((row) => row.id);
	},

	/** Stamp a pass that the job stopped waiting for, so it goes to the back of
	 *  the queue and the settings card says why. */
	recordTimeout: async (ctx: Ctx): Promise<void> => {
		const row = await readConnection(ctx);
		if (row) await recordFailure(ctx, row, "The sync took too long.");
	},

	/** The absence.io holiday set the last pass cached. `fetched` is false until
	 *  a pass has read it, so a reader can fall back to Farmer's own. */
	cachedHolidays: async (ctx: Ctx) => {
		const row = await db.query.absenceIoConnection.findFirst({
			where: eq(absenceIoConnection.organizationId, ctx.organizationId),
			columns: { holidays: true, holidaysFetchedAt: true, holidaySource: true },
		});
		return {
			preferred: row?.holidaySource === "absence_io",
			fetched: Boolean(row?.holidaysFetchedAt),
			holidays: row?.holidays ?? [],
		};
	},

	/** Everything the settings card shows. The key never leaves: only its hint. */
	status: async (ctx: Ctx) => {
		await requireAdmin(ctx);
		const row = await readConnection(ctx);
		if (!row) return null;
		const mapped = await ctxDb(ctx).query.absenceIoReason.findMany({
			where: eq(absenceIoReason.organizationId, ctx.organizationId),
		});
		const byReason = new Map(mapped.map((entry) => [entry.reasonId, entry]));
		return {
			keyId: row.keyId,
			keyHint: row.keyHint,
			syncStart: row.syncStart,
			manualMode: row.manualMode,
			holidaySource: row.holidaySource,
			lastRunAt: row.lastRunAt,
			lastCounts: row.lastCounts,
			lastError: row.lastError,
			/** The last pass stopped at the mass-removal guard. */
			needsConfirm: Boolean(row.lastCounts?.pendingRemoval),
			pendingRemoval: row.lastCounts?.pendingRemoval ?? null,
			/** No reason is mapped: synced rows stay locked as they are. */
			unmapped: row.lastCounts?.unmapped ?? false,
			unmatched: row.unmatched,
			heldBack: row.heldBack,
			holidaysFetchedAt: row.holidaysFetchedAt,
			reasons: row.reasons.map((reason: AbsenceIoReasonInfo) => ({
				...reason,
				taskId: byReason.get(reason.id)?.taskId ?? null,
				note: byReason.get(reason.id)?.note ?? "",
			})),
		};
	},

	/** Check the key with one reasons call, then store it sealed. Reconnecting
	 *  replaces the key and keeps the map and the settings. */
	connect: async (ctx: Ctx, input: ConnectAbsenceIoInput) => {
		await requireAdmin(ctx);
		const credentials = { keyId: input.keyId, key: input.key };
		let reasons: AbsenceIoReasonInfo[];
		try {
			const found = await absenceSource().listReasons(credentials);
			reasons = found.map((reason) => ({
				id: reason._id,
				name: reason.name,
				countsAsWork: reason.countsAsWork,
				isHourly: reason.isHourly,
			}));
		} catch (error) {
			throw new UserFacingError(
				error instanceof AbsenceIoError
					? error.message
					: "absence.io could not be checked",
			);
		}
		const today = dayKeyInTz(new Date(), await ctxTimezone(ctx));
		const apiKey = sealSecret(input.key);
		const keyHint = `...${input.key.slice(-4)}`;
		const [row] = await db
			.insert(absenceIoConnection)
			.values({
				organizationId: ctx.organizationId,
				keyId: input.keyId,
				apiKey,
				keyHint,
				connectedByUserId: ctx.userId || null,
				syncStart: await defaultSyncStart(ctx, today),
				reasons,
			})
			.onConflictDoUpdate({
				target: absenceIoConnection.organizationId,
				set: {
					keyId: input.keyId,
					apiKey,
					keyHint,
					connectedByUserId: ctx.userId || null,
					reasons,
					lastError: null,
					updatedAt: new Date(),
				},
			})
			.returning({ id: absenceIoConnection.id });
		await recordAudit(ctx, {
			kind: "absence_io.connected",
			target: { type: "absence_io", id: row?.id ?? "", label: "absence.io" },
		});
		return { reasons };
	},

	/** Remove the key. Rows the sync wrote stay as ordinary manual rows: the
	 *  link is cleared, so a later connection cannot remove them. */
	disconnect: async (ctx: Ctx) => {
		await requireAdmin(ctx);
		const removed = await withCtxTx(ctx, async (tx) => {
			await lockOrganization(tx);
			const client = ctxDb(tx);
			await client
				.update(timeEntry)
				.set({ absenceIoId: null })
				.where(
					and(
						eq(timeEntry.organizationId, ctx.organizationId),
						isNotNull(timeEntry.absenceIoId),
					),
				);
			await client
				.delete(absenceIoReason)
				.where(eq(absenceIoReason.organizationId, ctx.organizationId));
			return client
				.delete(absenceIoConnection)
				.where(eq(absenceIoConnection.organizationId, ctx.organizationId))
				.returning({ id: absenceIoConnection.id });
		});
		ctxMemo(ctx).holidayCalendar = undefined;
		for (const row of removed) {
			await recordAudit(ctx, {
				kind: "absence_io.disconnected",
				target: { type: "absence_io", id: row.id, label: "absence.io" },
			});
		}
	},

	/** Read the reasons again, for a reason added in absence.io after connect. */
	refreshReasons: async (ctx: Ctx) => {
		await requireAdmin(ctx);
		const row = await requireConnection(ctx);
		const credentials = await openCredentials(row);
		if (!credentials)
			throw new UserFacingError(
				"The absence.io key cannot be read. Connect again.",
			);
		try {
			const found = await absenceSource().listReasons(credentials);
			const reasons = found.map((reason) => ({
				id: reason._id,
				name: reason.name,
				countsAsWork: reason.countsAsWork,
				isHourly: reason.isHourly,
			}));
			await db
				.update(absenceIoConnection)
				.set({ reasons, updatedAt: new Date() })
				.where(eq(absenceIoConnection.id, row.id));
			return { reasons };
		} catch (error) {
			throw new UserFacingError(
				error instanceof AbsenceIoError
					? error.message
					: "absence.io could not be read",
			);
		}
	},

	/** Replace the reason map. A reason left out of it is Skip. */
	updateReasonMap: async (ctx: Ctx, input: UpdateAbsenceIoReasonsInput) => {
		await requireAdmin(ctx);
		const row = await requireConnection(ctx);
		const names = new Map(
			row.reasons.map((reason) => [reason.id, reason.name]),
		);
		if (input.reasons.some((entry) => !names.has(entry.reasonId))) {
			throw new UserFacingError("Unknown absence.io reason");
		}
		await assertAbsenceTasks(
			ctx,
			input.reasons.flatMap((entry) => (entry.taskId ? [entry.taskId] : [])),
		);
		await withCtxTx(ctx, async (tx) => {
			await lockOrganization(tx);
			const client = ctxDb(tx);
			await client
				.delete(absenceIoReason)
				.where(eq(absenceIoReason.organizationId, ctx.organizationId));
			if (input.reasons.length > 0) {
				await client.insert(absenceIoReason).values(
					input.reasons.map((entry) => ({
						organizationId: ctx.organizationId,
						reasonId: entry.reasonId,
						reasonName: names.get(entry.reasonId) ?? "",
						taskId: entry.taskId,
						note: entry.note,
					})),
				);
			}
			await recordAudit(tx, {
				kind: "absence_io.reasons_updated",
				target: { type: "absence_io", id: row.id, label: "absence.io" },
				details: {
					mapped: input.reasons.filter((entry) => entry.taskId).length,
					skipped: input.reasons.filter((entry) => !entry.taskId).length,
				},
			});
		});
	},

	updateSettings: async (ctx: Ctx, input: UpdateAbsenceIoSettingsInput) => {
		await requireAdmin(ctx);
		const row = await requireConnection(ctx);
		await db
			.update(absenceIoConnection)
			.set({ ...input, updatedAt: new Date() })
			.where(eq(absenceIoConnection.id, row.id));
		ctxMemo(ctx).holidayCalendar = undefined;
		const changes = diffFields(row, { ...row, ...input }, [
			"syncStart",
			"manualMode",
			"holidaySource",
		]);
		if (changes) {
			await recordAudit(ctx, {
				kind: "absence_io.settings_updated",
				target: { type: "absence_io", id: row.id, label: "absence.io" },
				changes,
			});
		}
	},

	/** What a pass would write, and the history check. Writes nothing. */
	preview: async (ctx: Ctx, opts: { now?: Date } = {}) => {
		await requireAdmin(ctx);
		return absenceIoService.syncOrganization(ctx, {
			dryRun: true,
			now: opts.now,
		});
	},

	/** "Sync now": the scheduler's pass for one organization, on request.
	 *  `confirm` lets a pass that the mass-removal guard stopped go through. */
	syncNow: async (ctx: Ctx, opts: { now?: Date; confirm?: boolean } = {}) => {
		await requireAdmin(ctx);
		return absenceIoService.syncOrganization(ctx, {
			now: opts.now,
			confirm: opts.confirm,
		});
	},

	/**
	 * One pass for one organization. Never throws on an absence.io failure: it
	 * returns the error and, outside a dry run, records it on the state.
	 *
	 * Takes no authorization of its own. The scheduler is the caller that
	 * matters, and the two admin entry points above gate the rest.
	 */
	syncOrganization: async (
		ctx: Ctx,
		opts: { dryRun?: boolean; now?: Date; confirm?: boolean } = {},
	): Promise<SyncResult> => {
		const dryRun = opts.dryRun ?? false;
		const started = await startPass(ctx, dryRun, opts.now ?? new Date());
		if (!started.ok) return started;
		const { pass } = started;
		const { row, credentials } = pass;

		// With no reason mapped the plan removes every synced row: skip it.
		if ((await mappedReasons(ctx)).size === 0) {
			return skipUnmapped(ctx, pass, dryRun);
		}

		const read = await guardPass(ctx, row, dryRun, () =>
			planPass(ctx, pass, dryRun),
		);
		if (!read.ok) return read;
		const planned = read.value;
		const { history, users } = planned;
		if (dryRun) {
			const { plan } = planned;
			return { ok: true, dryRun, plan, counts: countsOf(plan), history };
		}
		const pending = breakerCheck(planned.plan, planned.synced, opts.confirm);
		if (pending) return pauseForConfirm(ctx, row, pending);

		const holidays = await readHolidays(credentials, users);
		const written = await guardPass(ctx, row, false, () =>
			commitPass(ctx, pass, { plan: planned.plan, holidays }),
		);
		if (!written.ok) return written;
		// The pass may have stored a new holiday set; this Ctx read the old one.
		ctxMemo(ctx).holidayCalendar = undefined;
		await notifyPeople(ctx, written.value.plan, planned.synced);
		return { ok: true, dryRun, ...written.value, history: null };
	},
};
