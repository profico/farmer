// The absence.io sync decides here, with no database and no clock.
//
// `planAbsenceSync` turns what absence.io says and what Farmer holds into the
// writes that make Farmer agree. The service reads, calls this, then applies
// the answer in one transaction.

import type { AbsenceIoHeldBack } from "../db/schema/absence";
import { MAX_DAY_SECONDS } from "./working-day";

export type PlanReason = { taskId: string; note: string };

export type PlanAbsence = {
	id: string;
	reasonId: string;
	/** The absence.io id of the person. */
	userRef: string;
	days: { date: string; value: number; weekend: boolean; holiday: boolean }[];
};

/** A row an earlier pass wrote. */
export type SyncedRow = {
	id: string;
	userId: string;
	date: string;
	absenceIoId: string;
	taskId: string;
	description: string;
	durationSeconds: number;
};

/** An absence row a person (not the sync) made. */
export type ManualAbsenceRow = { id: string; userId: string; date: string };

export type PlanInput = {
	absences: PlanAbsence[];
	/** absence.io user id -> email. */
	emailByUserRef: ReadonlyMap<string, string>;
	/** absence.io reason id -> the task it books. A skipped reason is absent. */
	reasons: ReadonlyMap<string, PlanReason>;
	/** Lower-case email -> member. */
	userIdByEmail: ReadonlyMap<string, string>;
	/** What a whole day off books for the person; 0 when they do not work. */
	daySeconds: (userId: string, date: string) => number;
	synced: SyncedRow[];
	manualAbsence: ManualAbsenceRow[];
	/** Seconds of non-absence, non-fill time on a `userId|date` key. */
	workedSeconds: ReadonlyMap<string, number>;
	lockedThrough: string | null;
	syncStart: string;
	windowEnd: string;
};

export type PlannedEntry = {
	userId: string;
	date: string;
	absenceIoId: string;
	taskId: string;
	description: string;
	durationSeconds: number;
};

type RowRef = { id: string; userId: string; date: string };

export type AbsenceSyncPlan = {
	add: PlannedEntry[];
	change: (PlannedEntry & { id: string })[];
	remove: RowRef[];
	/** Manual absence rows that absence.io replaces. */
	replaceManual: RowRef[];
	heldBack: AbsenceIoHeldBack[];
	/** Emails (or absence.io ids) of people that match no member. */
	unmatched: string[];
};

export const dayKey = (userId: string, date: string) => `${userId}|${date}`;

/** The day of an absence.io ISO timestamp. Never converted to a time zone:
 *  absence.io stores midnight UTC, which shifts a day west of UTC. */
export const absenceDay = (iso: string) => iso.slice(0, 10);

type Resolver = Pick<PlanInput, "emailByUserRef" | "userIdByEmail">;

/** The member an absence.io person is, matched by email in any letter case. */
const memberOf = (input: Resolver, userRef: string) => {
	const email = input.emailByUserRef.get(userRef)?.toLowerCase();
	return { email, userId: email ? input.userIdByEmail.get(email) : undefined };
};

/** A day that books time: a real day off on a working day, not a weekend or a
 *  holiday absence.io flagged. */
const countsAsDay = (day: PlanAbsence["days"][number]) =>
	day.value > 0 && !day.weekend && !day.holiday;

const collectDesired = (input: PlanInput) => {
	const desired = new Map<string, PlannedEntry>();
	const unmatched = new Set<string>();
	const absences = [...input.absences].sort((a, b) => a.id.localeCompare(b.id));
	for (const absence of absences) {
		const reason = input.reasons.get(absence.reasonId);
		if (!reason) continue;
		const { email, userId } = memberOf(input, absence.userRef);
		if (!userId) {
			unmatched.add(email ?? absence.userRef);
			continue;
		}
		for (const day of absence.days.filter(countsAsDay)) {
			const date = absenceDay(day.date);
			const key = dayKey(userId, date);
			// One entry per person-day; the lowest absence id wins.
			if (
				date < input.syncStart ||
				date > input.windowEnd ||
				desired.has(key)
			) {
				continue;
			}
			const durationSeconds = input.daySeconds(userId, date);
			if (durationSeconds === 0) continue;
			desired.set(key, {
				userId,
				date,
				absenceIoId: absence.id,
				taskId: reason.taskId,
				description: reason.note,
				durationSeconds,
			});
		}
	}
	return { desired, unmatched };
};

const differs = (row: SyncedRow, want: PlannedEntry) =>
	row.absenceIoId !== want.absenceIoId ||
	row.taskId !== want.taskId ||
	row.description !== want.description ||
	row.durationSeconds !== want.durationSeconds;

const rowRef = (row: RowRef): RowRef => ({
	id: row.id,
	userId: row.userId,
	date: row.date,
});

const groupByDay = <T extends { userId: string; date: string }>(rows: T[]) => {
	const grouped = new Map<string, T[]>();
	for (const row of rows) {
		const key = dayKey(row.userId, row.date);
		grouped.set(key, [...(grouped.get(key) ?? []), row]);
	}
	return grouped;
};

/** Why a wanted day is not written, or null. A locked month is never touched;
 *  a write that grows the day past 24 hours is reported, not thrown. */
const holdReason = (
	input: Pick<PlanInput, "lockedThrough" | "workedSeconds">,
	want: PlannedEntry,
	grows: boolean,
): AbsenceIoHeldBack["why"] | null => {
	if (input.lockedThrough !== null && want.date <= input.lockedThrough) {
		return "locked_month";
	}
	const worked = input.workedSeconds.get(dayKey(want.userId, want.date)) ?? 0;
	return grows && worked + want.durationSeconds > MAX_DAY_SECONDS
		? "day_full"
		: null;
};

/** Plan one wanted day against what Farmer holds for it. */
const planDay = (
	plan: AbsenceSyncPlan,
	input: PlanInput,
	want: PlannedEntry,
	held: { synced: SyncedRow[]; manual: ManualAbsenceRow[] },
) => {
	const [first, ...extra] = held.synced;
	const stale = first ? differs(first, want) : true;
	if (!stale && extra.length === 0 && held.manual.length === 0) return;

	const why = holdReason(input, want, stale);
	if (why) {
		plan.heldBack.push({ userId: want.userId, date: want.date, why });
		return;
	}
	if (!first) plan.add.push(want);
	else if (stale) plan.change.push({ ...want, id: first.id });
	plan.remove.push(...extra.map(rowRef));
	plan.replaceManual.push(...held.manual.map(rowRef));
};

export const planAbsenceSync = (input: PlanInput): AbsenceSyncPlan => {
	const { desired, unmatched } = collectDesired(input);
	const plan: AbsenceSyncPlan = {
		add: [],
		change: [],
		remove: [],
		replaceManual: [],
		heldBack: [],
		unmatched: [...unmatched].sort(),
	};
	const syncedByKey = groupByDay(input.synced);
	const manualByKey = groupByDay(input.manualAbsence);

	for (const [key, want] of desired) {
		planDay(plan, input, want, {
			synced: syncedByKey.get(key) ?? [],
			manual: manualByKey.get(key) ?? [],
		});
	}
	// A synced day absence.io no longer holds. A locked one stays.
	for (const row of input.synced) {
		if (desired.has(dayKey(row.userId, row.date))) continue;
		if (input.lockedThrough !== null && row.date <= input.lockedThrough) {
			plan.heldBack.push({
				userId: row.userId,
				date: row.date,
				why: "locked_month",
			});
		} else {
			plan.remove.push(rowRef(row));
		}
	}
	return plan;
};

/** The plan again, against the lock and the worked time read inside the apply
 *  transaction. A day that no longer fits is held back whole: none of its
 *  writes happen, and it is reported. Never throws. */
export const recheckPlan = (
	plan: AbsenceSyncPlan,
	fresh: Pick<PlanInput, "lockedThrough" | "workedSeconds">,
): AbsenceSyncPlan => {
	const held = new Map<string, AbsenceIoHeldBack>();
	const hold = (
		row: { userId: string; date: string },
		why: AbsenceIoHeldBack["why"],
	) =>
		held.set(dayKey(row.userId, row.date), {
			userId: row.userId,
			date: row.date,
			why,
		});
	for (const want of [...plan.add, ...plan.change]) {
		const why = holdReason(fresh, want, true);
		if (why) hold(want, why);
	}
	for (const row of [...plan.remove, ...plan.replaceManual]) {
		if (fresh.lockedThrough !== null && row.date <= fresh.lockedThrough) {
			hold(row, "locked_month");
		}
	}
	const free = <T extends { userId: string; date: string }>(rows: T[]) =>
		rows.filter((row) => !held.has(dayKey(row.userId, row.date)));
	return {
		add: free(plan.add),
		change: free(plan.change),
		remove: free(plan.remove),
		replaceManual: free(plan.replaceManual),
		heldBack: [...plan.heldBack, ...held.values()],
		unmatched: plan.unmatched,
	};
};

export type HistoryRow = {
	userId: string;
	month: string;
	absenceIoDays: number;
	farmerDays: number;
};

/** The `userId|date` keys absence.io books before `syncStart`. */
const historyDays = (
	input: Resolver & {
		absences: PlanAbsence[];
		reasons: ReadonlyMap<string, PlanReason>;
		syncStart: string;
	},
) => {
	const keys = new Set<string>();
	for (const absence of input.absences) {
		if (!input.reasons.has(absence.reasonId)) continue;
		const { userId } = memberOf(input, absence.userRef);
		if (!userId) continue;
		for (const day of absence.days.filter(countsAsDay)) {
			const date = absenceDay(day.date);
			if (date < input.syncStart) keys.add(dayKey(userId, date));
		}
	}
	return keys;
};

/** Per person and month before the sync start: the absence days absence.io
 *  holds against the absence days Farmer holds. A difference is for a person
 *  to look at; the sync never writes before its start. */
export const historyCheck = (
	input: Resolver & {
		absences: PlanAbsence[];
		reasons: ReadonlyMap<string, PlanReason>;
		farmerAbsence: { userId: string; date: string }[];
		syncStart: string;
	},
): HistoryRow[] => {
	const theirs = historyDays(input);
	const ours = new Set(
		input.farmerAbsence
			.filter((row) => row.date < input.syncStart)
			.map((row) => dayKey(row.userId, row.date)),
	);
	const rows = new Map<string, HistoryRow>();
	const bump = (key: string, field: "absenceIoDays" | "farmerDays") => {
		const [userId = "", date = ""] = key.split("|");
		const month = date.slice(0, 7);
		const id = `${userId}|${month}`;
		const row = rows.get(id) ?? {
			userId,
			month,
			absenceIoDays: 0,
			farmerDays: 0,
		};
		row[field] += 1;
		rows.set(id, row);
	};
	for (const key of theirs) bump(key, "absenceIoDays");
	for (const key of ours) bump(key, "farmerDays");
	return [...rows.values()].sort(
		(a, b) =>
			a.month.localeCompare(b.month) || a.userId.localeCompare(b.userId),
	);
};
