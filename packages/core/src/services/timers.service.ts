import { and, eq, exists, isNull, not, sql } from "drizzle-orm";

import { member, organization } from "../db/schema/auth";
import { project, task, timeEntry } from "../db/schema/domain";
import { memberProfile } from "../db/schema/people";
import { runningTimer, timerSettings } from "../db/schema/timer";
import { descriptionRequiredFor } from "../lib/task-rules";
import { dayKeyInTz, headStartTooLong, snapToQuarterHour } from "../lib/time";
import type {
	ConfirmTimerInput,
	StartTimerInput,
	TimerSettingsInput,
	UpdateTimerInput,
} from "../schema/timer";
import { ctxAccess, ctxDb, ctxTimezone, withCtxTx } from "./context";
import { assertProjectInOrg, assertTaskAvailable } from "./guards";
import {
	publishTimerChange,
	type TimerChange,
	type TimerSnapshot,
} from "./native-push";
import { timeEntriesService } from "./time-entries.service";
import type { Ctx } from "./types";

/**
 * The stopwatch (issues #59 and #43).
 *
 * It measures and does not record. `confirm` is the only function here that
 * writes a time entry, and it writes through `timeEntriesService.create`, so
 * every entry rule (24 hours a day, the mandatory note, the task taxonomy)
 * applies to a measured hour as it does to a typed one. The figure is snapped
 * before anybody sees it.
 *
 * One timer per person, not per workspace (see `db/schema/timer.ts`). Every
 * function takes a Ctx and a write names the organization, but `get` does not
 * filter by it. A timer in another workspace must be visible from this one.
 *
 * A timer may continue an entry (issue #107). It measures on top of the entry's
 * duration, and confirming it rewrites the entry through
 * `timeEntriesService.update`. Every read joins the entry's duration, project,
 * task and note (issue #121), so the clock and the timesheet agree. The copy in
 * `running_timer` is used only when the entry is gone.
 */

/** The default cap on a timer nobody stopped. A missing `timer_settings` row
 *  means this, as a missing `notification_settings` row means its defaults. */
export const DEFAULT_TIMER_MAX_SECONDS = 12 * 3600;

export type TimerView = {
	id: string;
	organizationId: string;
	/** The workspace the entry will land in — its slug and name, so a surface in
	 *  another workspace can say where the timer is running. */
	organizationSlug: string;
	organizationName: string;
	/** True when the timer belongs to the workspace that asked. */
	here: boolean;
	projectId: string | null;
	projectName: string | null;
	taskId: string;
	taskName: string;
	/** Whether the entry this timer becomes will need a note — the task rule,
	 *  answered here rather than restated by each surface. The CLI cannot read
	 *  `lib/task-rules` at all (its import boundary is linted), and asking for a
	 *  note it does not need is as wrong as refusing one it does. */
	taskNeedsDescription: boolean;
	description: string;
	/** The entry this timer continues, or null when stopping it writes a new
	 *  one. `entryDate` is that entry's day, which is where the time lands. */
	timeEntryId: string | null;
	entryDate: string | null;
	/** What the continued entry held before the clock began — part of
	 *  `elapsedSeconds`, but not of what the clock measured. Zero otherwise. */
	entrySeconds: number;
	/** When the clock first began — never moved by a pause. A head start moves
	 *  it back by the time it gives, since that is when the work began. */
	startedAt: Date;
	/** True while the clock is held. A paused timer measures nothing, keeps its
	 *  figure and may be held for as long as somebody wants. */
	paused: boolean;
	/** Null while it runs; set once the sweep dropped it for passing the cap. */
	droppedAt: Date | null;
	/** Seconds measured so far, or the whole run of a dropped timer, plus what
	 *  a continued entry already held. Pauses are not in it: what is counted is
	 *  the running segments. */
	elapsedSeconds: number;
	/** What confirming it would log: `snapToQuarterHour(elapsedSeconds)`, which
	 *  rounds to the NEAREST quarter hour and never below one. The figure is
	 *  shown before it is saved, and may be corrected there. */
	snappedSeconds: number;
	/** The server's clock, so a browser with a wrong one can draw the elapsed
	 *  figure against the same instant the server will measure against. */
	serverNow: Date;
};

/** What the clock has measured: the segments that finished, plus the one that
 *  is running. A paused timer has no running segment, so its figure stands
 *  still — that is the whole of what a pause does. */
const elapsedOf = (
	row: {
		runningSince: Date | null;
		accumulatedSeconds: number;
		droppedAt: Date | null;
	},
	now: Date,
) => {
	const current = row.runningSince
		? ((row.droppedAt ?? now).getTime() - row.runningSince.getTime()) / 1000
		: 0;

	return Math.max(0, row.accumulatedSeconds + Math.round(current));
};

// A timer that continues an entry reads the entry's project, task and note on
// every read, as it reads the entry's hours. The copy in `running_timer` was
// taken at start, and an edit to the entry while the clock runs would be lost
// when the stale copy was confirmed over it (issue #121). The entry is the
// one source while it exists. The copy is used when no entry is joined.
const projectIdOf = sql<
	string | null
>`case when ${timeEntry.id} is null then ${runningTimer.projectId} else ${timeEntry.projectId} end`;
// Exported for `jobs/timer-sweep.ts`, which names the task in its notice by the
// same rule, so the notice and the card cannot disagree.
export const taskIdOf = sql<string>`coalesce(${timeEntry.taskId}, ${runningTimer.taskId})`;
const descriptionOf = sql<string>`coalesce(${timeEntry.description}, ${runningTimer.description})`;

/** True while the timer's owner is a member of the timer's workspace. */
const stillThere = (ctx: Ctx) =>
	exists(
		ctxDb(ctx)
			.select({ one: sql`1` })
			.from(member)
			.leftJoin(
				memberProfile,
				and(
					eq(memberProfile.organizationId, member.organizationId),
					eq(memberProfile.userId, member.userId),
				),
			)
			.where(
				and(
					eq(member.organizationId, runningTimer.organizationId),
					eq(member.userId, runningTimer.userId),
					isNull(memberProfile.claimPendingSince),
					isNull(memberProfile.archivedAt),
				),
			),
	);

const rowOf = async (ctx: Ctx, userId: string) =>
	ctxDb(ctx)
		.select({
			id: runningTimer.id,
			organizationId: runningTimer.organizationId,
			organizationSlug: organization.slug,
			organizationName: organization.name,
			projectId: projectIdOf.as("project_id"),
			projectName: project.name,
			taskId: taskIdOf.as("task_id"),
			taskName: task.name,
			taskIsAbsence: task.isAbsence,
			taskSystemKey: task.systemKey,
			description: descriptionOf.as("description"),
			timeEntryId: timeEntry.id,
			entryDate: timeEntry.date,
			entryDurationSeconds: timeEntry.durationSeconds,
			startedAt: runningTimer.startedAt,
			runningSince: runningTimer.runningSince,
			accumulatedSeconds: runningTimer.accumulatedSeconds,
			droppedAt: runningTimer.droppedAt,
		})
		.from(runningTimer)
		.innerJoin(organization, eq(organization.id, runningTimer.organizationId))
		.leftJoin(timeEntry, eq(timeEntry.id, runningTimer.timeEntryId))
		.innerJoin(task, eq(task.id, taskIdOf))
		.leftJoin(project, eq(project.id, projectIdOf))
		.where(
			and(
				eq(runningTimer.userId, userId),
				stillThere(ctx),
				// A bound principal sees only its own workspace's timer.
				ctx.boundToOrganization
					? eq(runningTimer.organizationId, ctx.organizationId)
					: undefined,
			),
		)
		.limit(1);

const viewOf = (
	ctx: Ctx,
	row: Awaited<ReturnType<typeof rowOf>>[number],
	now: Date,
): TimerView => {
	const { entryDurationSeconds, ...fields } = row;
	const entrySeconds = entryDurationSeconds ?? 0;
	const elapsedSeconds = entrySeconds + elapsedOf(row, now);

	return {
		...fields,
		entrySeconds,
		here: row.organizationId === ctx.organizationId,
		taskNeedsDescription: descriptionRequiredFor({
			isAbsence: row.taskIsAbsence,
			systemKey: row.taskSystemKey,
		}),
		paused: row.runningSince === null && row.droppedAt === null,
		elapsedSeconds,
		snappedSeconds: snapToQuarterHour(elapsedSeconds),
		serverNow: now,
	};
};

/** The timer as the phone shows it (ADR 0006). The figure is taken at
 *  `serverNow`, so the widget's sum `accumulatedSeconds + (now -
 *  runningSinceMs)` is the elapsed figure at any later moment. */
const snapshotOf = (view: TimerView): TimerSnapshot => ({
	state: view.paused ? "held" : "running",
	runningSinceMs: view.paused ? null : view.serverNow.getTime(),
	accumulatedSeconds: view.elapsedSeconds,
	workspace: view.organizationSlug,
	labels: {
		workspace: view.organizationName,
		project: view.projectName,
		task: view.taskName,
	},
});

/** Tell the person's phones, after the write. It returns at once and never
 *  throws, so a relay that is down cannot fail or slow a timer write. */
const announce = (ctx: Ctx, change: TimerChange): void => {
	publishTimerChange(ctx.userId, change);
};

const readSettings = async (ctx: Ctx): Promise<{ maxSeconds: number }> => {
	const row = await ctxDb(ctx).query.timerSettings.findFirst({
		where: and(
			eq(timerSettings.organizationId, ctx.organizationId),
			eq(timerSettings.userId, ctx.userId),
		),
		columns: { maxSeconds: true },
	});

	return { maxSeconds: row?.maxSeconds ?? DEFAULT_TIMER_MAX_SECONDS };
};

/** The person's own timer, or null. Reads by person, never by workspace. */
const read = async (ctx: Ctx, now: Date): Promise<TimerView | null> => {
	const [row] = await rowOf(ctx, ctx.userId);

	return row ? viewOf(ctx, row, now) : null;
};

/** The three sentences every control on a timer has to be able to say before
 *  it touches the row: there is one, it is not a dropped notice, and it belongs
 *  to the workspace that asked. `verb` names the control in the message. */
const assertDrivable = async (
	ctx: Ctx,
	now: Date,
	verb: string,
): Promise<TimerView> => {
	const running = await read(ctx, now);
	if (!running) throw new Error("No timer is running");
	if (running.droppedAt) {
		throw new Error("This timer was dropped and can only be dismissed");
	}
	if (!running.here) {
		throw new Error(
			`This timer belongs to ${running.organizationName}. ${verb} it there.`,
		);
	}

	return running;
};

/** A timer can outlive the membership it was started under. It shows nothing,
 *  and the next start replaces it: the index allows one row per person. */
const dropLeftoverTimer = async (ctx: Ctx): Promise<void> => {
	await ctxDb(ctx)
		.delete(runningTimer)
		.where(and(eq(runningTimer.userId, ctx.userId), not(stillThere(ctx))));
};

/** A bound principal's read hides a timer in another workspace. The unique
 *  index would still refuse the insert, so refuse it here, with no name. */
const assertNoHiddenTimer = async (ctx: Ctx): Promise<void> => {
	if (!ctx.boundToOrganization) return;
	const [other] = await ctxDb(ctx)
		.select({ id: runningTimer.id })
		.from(runningTimer)
		.where(eq(runningTimer.userId, ctx.userId))
		.limit(1);
	if (other) throw new Error("A timer is already running. Stop it first.");
};

export const timersService = {
	get: async (ctx: Ctx, opts: { now?: Date } = {}): Promise<TimerView | null> =>
		read(ctx, opts.now ?? new Date()),

	/**
	 * Start measuring.
	 *
	 * The running row is read first so a second start answers a sentence naming
	 * what is already running, rather than the driver error that
	 * `running_timer_user_unq` would otherwise raise — which every surface can
	 * only report as a server failure. `timeEntriesService.create` asks the same
	 * question of the fill-block index for the same reason.
	 *
	 * Two ways to start that are not from zero (issue #107). A head start is
	 * time worked before somebody remembered the timer: it is banked as if the
	 * clock had measured it, `startedAt` moves back by it, and it must leave room
	 * under the person's cap, or the sweep would drop the timer on its next
	 * pass. Continuing an entry copies the entry's project, task and note into
	 * the row as a fallback, and measures on top of what it holds. Every read
	 * joins the entry again and shows its current values, and the copy is shown
	 * only when the entry is gone. The entry's own hours do not count
	 * towards the cap, which is a limit on a clock nobody stopped.
	 */
	start: async (
		ctx: Ctx,
		input: StartTimerInput,
		opts: { now?: Date } = {},
	): Promise<TimerView> => {
		const now = opts.now ?? new Date();
		await dropLeftoverTimer(ctx);
		const running = await read(ctx, now);
		if (!running) await assertNoHiddenTimer(ctx);
		if (running) {
			throw new Error(
				running.droppedAt
					? "A timer is waiting to be dismissed. Dismiss it, then start a new one."
					: running.here
						? `A timer is already running on ${running.taskName}. Stop it first.`
						: `A timer is already running in ${running.organizationName}. Stop it first.`,
			);
		}

		let projectId = input.projectId;
		let taskId = input.taskId;
		let description = input.description?.trim() ?? "";
		if (input.timeEntryId) {
			const entry = await timeEntriesService.getOwn(ctx, input.timeEntryId);
			if (!entry) throw new Error("Time entry not found");
			// Its length is whatever the working day has left, so a clock on top
			// of it would be overwritten by the next recompute.
			if (entry.fillsDay) {
				throw new Error(
					"A work-time block fills the rest of the day, so a timer cannot continue it",
				);
			}
			projectId = entry.projectId ?? undefined;
			taskId = entry.taskId;
			description = entry.description;
		}
		if (!taskId) throw new Error("Pick a task, or an entry to continue");

		const headStartSeconds = input.headStartSeconds ?? 0;
		if (headStartSeconds > 0) {
			const { maxSeconds } = await readSettings(ctx);
			if (headStartSeconds >= maxSeconds) {
				throw new Error(headStartTooLong(maxSeconds));
			}
		}

		if (projectId) {
			await assertProjectInOrg(ctx, projectId);
			(await ctxAccess(ctx)).assertCanTrackOn(projectId);
		}
		const taskRow = await assertTaskAvailable(ctx, taskId, projectId);
		if (taskRow.isAbsence) {
			throw new Error("Time off is booked as a span, not measured by a timer");
		}

		await ctxDb(ctx)
			.insert(runningTimer)
			.values({
				organizationId: ctx.organizationId,
				userId: ctx.userId,
				projectId: projectId ?? null,
				taskId,
				description,
				timeEntryId: input.timeEntryId ?? null,
				startedAt: new Date(now.getTime() - headStartSeconds * 1000),
				runningSince: now,
				accumulatedSeconds: headStartSeconds,
			});

		const started = await read(ctx, now);
		if (!started) throw new Error("Failed to start the timer");
		announce(ctx, { type: "start", timer: snapshotOf(started) });

		return started;
	},

	/** Change what a running timer says it is measuring. */
	update: async (
		ctx: Ctx,
		input: UpdateTimerInput,
		opts: { now?: Date } = {},
	): Promise<TimerView> => {
		const now = opts.now ?? new Date();
		const running = await read(ctx, now);
		if (!running) throw new Error("No timer is running");
		if (running.droppedAt) {
			throw new Error("This timer was dropped and can only be dismissed");
		}
		if (!running.here) {
			throw new Error(
				`This timer belongs to ${running.organizationName}. Change it there.`,
			);
		}
		// The entry owns these fields while the timer continues it, so a change
		// here would be invisible on the next read.
		if (running.timeEntryId) {
			throw new Error(
				"This timer continues an entry. Edit the entry to change its project, task or note.",
			);
		}

		const projectId =
			input.projectId === undefined ? running.projectId : input.projectId;
		const taskId = input.taskId ?? running.taskId;

		if (projectId) {
			await assertProjectInOrg(ctx, projectId);
			(await ctxAccess(ctx)).assertCanTrackOn(projectId);
		}
		const taskRow = await assertTaskAvailable(
			ctx,
			taskId,
			projectId ?? undefined,
		);
		if (taskRow.isAbsence) {
			throw new Error("Time off is booked as a span, not measured by a timer");
		}

		await ctxDb(ctx)
			.update(runningTimer)
			.set({
				projectId,
				taskId,
				description:
					input.description === undefined
						? running.description
						: input.description.trim(),
				updatedAt: now,
			})
			.where(eq(runningTimer.id, running.id));

		const updated = await read(ctx, now);
		if (!updated) throw new Error("Failed to update the timer");
		announce(ctx, { type: "update", timer: snapshotOf(updated) });

		return updated;
	},

	/**
	 * Hold the clock, for as long as somebody wants.
	 *
	 * The running segment is banked into `accumulatedSeconds` and the row stops
	 * measuring, so nothing grows while a person is at lunch or in a meeting
	 * about something else. `jobs/timer-sweep.ts` skips a paused timer for the
	 * same reason: the cap is a limit on measured time, and a paused timer is
	 * not measuring.
	 *
	 * Pausing an already paused timer answers the row as it stands rather than
	 * refusing. Two surfaces drive one clock, and a phone that pressed pause a
	 * second after a laptop did should not be shown an error about it.
	 */
	pause: async (ctx: Ctx, opts: { now?: Date } = {}): Promise<TimerView> => {
		const now = opts.now ?? new Date();
		const running = await assertDrivable(ctx, now, "Pause");
		if (running.paused) return running;

		await ctxDb(ctx)
			.update(runningTimer)
			.set({
				runningSince: null,
				// Only what the clock measured. The entry's own hours are joined
				// on every read, and banking them here would count them twice.
				accumulatedSeconds: running.elapsedSeconds - running.entrySeconds,
				updatedAt: now,
			})
			.where(eq(runningTimer.id, running.id));

		const paused = await read(ctx, now);
		if (!paused) throw new Error("Failed to pause the timer");
		announce(ctx, { type: "update", timer: snapshotOf(paused) });

		return paused;
	},

	/** Start a new running segment. Resuming a timer that is already running
	 *  answers it unchanged, for the reason `pause` gives. */
	resume: async (ctx: Ctx, opts: { now?: Date } = {}): Promise<TimerView> => {
		const now = opts.now ?? new Date();
		const running = await assertDrivable(ctx, now, "Resume");
		if (!running.paused) return running;

		await ctxDb(ctx)
			.update(runningTimer)
			.set({ runningSince: now, updatedAt: now })
			.where(eq(runningTimer.id, running.id));

		const resumed = await read(ctx, now);
		if (!resumed) throw new Error("Failed to resume the timer");
		announce(ctx, { type: "update", timer: snapshotOf(resumed) });

		return resumed;
	},

	/**
	 * Log the measured time and clear the timer, in one transaction.
	 *
	 * Anything that can refuse the entry (an archived task, a missing required
	 * note, a day with 24 hours) refuses the whole confirm, and the timer
	 * survives. Never lose a measurement to a message the person can act on.
	 *
	 * The project is re-checked for being live, because a timer outlives the
	 * project state at its start.
	 *
	 * A timer that continues an entry rewrites it through
	 * `timeEntriesService.update`, which applies the same day rules as `create`.
	 * `update` is a full-form edit, so a field that the caller left out comes
	 * from the entry. The overtime mark is kept, because no confirming surface
	 * shows it.
	 *
	 * Every input field but `overtime` is optional. An absent date, project,
	 * task or note takes the live value, read under the lock: the entry's, or
	 * the timer's copy once the entry is gone. The duration is the entry's live
	 * hours plus the measured part, snapped. A caller that read the timer sends
	 * that part as `measuredSeconds`, so the person's figure is saved and an
	 * inline edit of the hours is kept. Without it, the server uses its own
	 * measured time. `durationSeconds` wins when sent.
	 *
	 * Read everything inside the transaction, and lock the continued entry
	 * before the write. An entry deleted in another tab is then either gone (the
	 * figure becomes a new entry, as `on delete set null` promises) or the
	 * delete waits for this write. The timer row is deleted last, and it must
	 * still exist, so two surfaces cannot confirm one timer twice.
	 *
	 * The phones hear of it after the commit. A caller that already holds a
	 * transaction would send before its commit. No caller does this today.
	 */
	confirm: async (
		ctx: Ctx,
		input: ConfirmTimerInput,
		opts: { now?: Date } = {},
	) => {
		const now = opts.now ?? new Date();
		// Resolved before the transaction opens: a cold lookup from inside it
		// would queue behind the transaction on a single connection.
		const timezone = input.date ? null : await ctxTimezone(ctx);
		const entry = await withCtxTx(ctx, async (txCtx) => {
			const [row] = await rowOf(txCtx, ctx.userId);
			if (!row) throw new Error("No timer is running");
			if (row.droppedAt) {
				throw new Error("This timer was dropped and can only be dismissed");
			}
			if (row.organizationId !== ctx.organizationId) {
				throw new Error(
					`This timer belongs to ${row.organizationName}. Stop it there.`,
				);
			}

			// FOR UPDATE, and a query of its own: Postgres cannot lock the
			// nullable side of the outer join `rowOf` reads the entry through.
			const [continued] = row.timeEntryId
				? await ctxDb(txCtx)
						.select({
							id: timeEntry.id,
							date: timeEntry.date,
							projectId: timeEntry.projectId,
							taskId: timeEntry.taskId,
							description: timeEntry.description,
							durationSeconds: timeEntry.durationSeconds,
							overtime: timeEntry.overtime,
						})
						.from(timeEntry)
						.where(
							and(
								eq(timeEntry.id, row.timeEntryId),
								eq(timeEntry.organizationId, ctx.organizationId),
								eq(timeEntry.userId, ctx.userId),
							),
						)
						.for("update")
				: [];

			// An absent field takes the live value. The locked read gives the
			// entry's own, so an edit that committed after `rowOf` read is seen.
			// When the timer has no entry, or the entry was deleted before the
			// lock, `continued` is empty and the field falls back to `rowOf`. That
			// is the timer's copy, or the entry's values as `rowOf` read them if
			// the entry was deleted between the two reads.
			const projectId =
				input.projectId === undefined
					? continued
						? continued.projectId
						: row.projectId
					: input.projectId;
			const taskId = input.taskId ?? continued?.taskId ?? row.taskId;
			const description = input.description ?? row.description;
			// The measured part the person saw, else the server's own. The
			// entry's hours are the live ones, from the locked read.
			const durationSeconds =
				input.durationSeconds ??
				snapToQuarterHour(
					(continued?.durationSeconds ?? 0) +
						(input.measuredSeconds ?? elapsedOf(row, now)),
				);

			if (projectId) {
				const live = await ctxDb(txCtx).query.project.findFirst({
					where: and(
						eq(project.id, projectId),
						eq(project.organizationId, ctx.organizationId),
						eq(project.status, "active"),
					),
					columns: { id: true },
				});
				if (!live) {
					throw new Error(
						"That project is archived. Pick another one for this time.",
					);
				}
			}

			const date =
				input.date ??
				continued?.date ??
				dayKeyInTz(row.startedAt, timezone ?? "UTC");
			const entry = continued
				? await timeEntriesService.update(txCtx, {
						timeEntryId: continued.id,
						date,
						projectId: projectId ?? undefined,
						taskId,
						description: input.description ?? continued.description,
						durationSeconds,
						overtime: input.overtime || continued.overtime,
						fillsDay: false,
					})
				: await timeEntriesService.create(txCtx, {
						date,
						projectId: projectId ?? undefined,
						taskId,
						description,
						durationSeconds,
						overtime: input.overtime,
						fillsDay: false,
					});
			if (!entry) throw new Error("Failed to log the time");

			const cleared = await ctxDb(txCtx)
				.delete(runningTimer)
				.where(eq(runningTimer.id, row.id))
				.returning({ id: runningTimer.id });
			// Another surface confirmed or discarded it first. Throwing rolls
			// the entry back, so the time is logged once.
			if (cleared.length === 0) throw new Error("No timer is running");

			return entry;
		});
		announce(ctx, { type: "end" });

		return entry;
	},

	/** Throw the timer away — or clear the notice a dropped one left. */
	discard: async (ctx: Ctx): Promise<void> => {
		const cleared = await ctxDb(ctx)
			.delete(runningTimer)
			.where(
				and(
					eq(runningTimer.userId, ctx.userId),
					// Only a session may clear a notice from another workspace.
					ctx.boundToOrganization
						? eq(runningTimer.organizationId, ctx.organizationId)
						: undefined,
				),
			)
			.returning({ droppedAt: runningTimer.droppedAt });
		// A dropped timer's activity ended when the sweep dropped it.
		if (cleared.some((row) => row.droppedAt === null)) {
			announce(ctx, { type: "end" });
		}
	},

	settings: readSettings,

	setSettings: async (
		ctx: Ctx,
		input: TimerSettingsInput,
	): Promise<{ maxSeconds: number }> => {
		await ctxDb(ctx)
			.insert(timerSettings)
			.values({
				organizationId: ctx.organizationId,
				userId: ctx.userId,
				maxSeconds: input.maxSeconds,
			})
			.onConflictDoUpdate({
				target: [timerSettings.organizationId, timerSettings.userId],
				set: { maxSeconds: input.maxSeconds, updatedAt: new Date() },
			});

		return { maxSeconds: input.maxSeconds };
	},
};
