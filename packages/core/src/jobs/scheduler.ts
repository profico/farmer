/**
 * The task runner.
 *
 * This deployment is a single long-lived Bun process, so an interval loop is
 * the whole mechanism: no external cron, no queue. Do not hang background work
 * off a read handler.
 *
 * It lives in `packages/core`, not in `apps/web/server.ts`, for two reasons:
 *
 *   - `vite dev` never loads server.ts, so nothing would run the sync engines
 *     in development. `bun run worker` (jobs/worker.ts) starts these schedulers
 *     as their own process.
 *   - The worker can move to its own container in production with a deploy
 *     change only.
 *
 * Every job is idempotent (the automation sweep reconciles, the log reminder
 * guards on notificationSettings.lastLogReminderDay, the Slack reminder claims
 * a row in slack_reminder_log before each send), so a missed, repeated or
 * overlapping tick is harmless.
 *
 * Environment variables:
 *   AUTOMATION_SYNC_ENABLED           - "false" to disable the automation sweep (default: on)
 *   AUTOMATION_SYNC_INTERVAL_MINUTES  - minutes between sweeps (default: 20)
 *   AUTOMATION_SYNC_CONCURRENCY       - people swept at once (default: 4)
 *   AUTOMATION_SYNC_USER_TIMEOUT_MS   - per-person ceiling (default: 120000)
 *   EXTERNAL_FETCH_TIMEOUT_MS         - deadline on every outbound API call (default: 15000)
 *   ABSENCE_SYNC_ENABLED              - "false" to stop the absence.io sync (default: on)
 *   ABSENCE_SYNC_INTERVAL_MINUTES     - minutes between absence.io syncs (default: 30)
 *   LOG_REMINDERS_ENABLED             - "false" to disable log reminders (default: on)
 *   LOG_REMINDERS_INTERVAL_MINUTES    - minutes between reminder sweeps (default: 30)
 *   SLACK_REMINDERS_ENABLED           - "false" to disable Slack reminders (default: on)
 *   SLACK_REMINDERS_INTERVAL_MINUTES  - minutes between Slack sweeps (default: 15)
 *   BUDGET_ALERTS_ENABLED             - "false" to stop the budget alerts (default: on)
 *   BUDGET_ALERTS_INTERVAL_MINUTES    - minutes between budget sweeps (default: 15)
 *   TIMER_SWEEP_ENABLED               - "false" to let a forgotten timer run (default: on)
 *   TIMER_SWEEP_INTERVAL_MINUTES      - minutes between timer sweeps (default: 15)
 *   UPLOAD_SWEEP_ENABLED              - "false" to keep unused uploads (default: on)
 *   UPLOAD_SWEEP_INTERVAL_MINUTES     - minutes between upload sweeps (default: 1440)
 *   WEBHOOK_DELIVERY_ENABLED          - "false" to stop sending webhooks (default: on)
 *   WEBHOOK_DELIVERY_INTERVAL_MINUTES - minutes between delivery ticks (default: 1)
 *   SCHEDULER_STARTUP_DELAY_MS        - delay before the first tick (default: 15000)
 *
 * Replicas: every instance runs the timers, but a tick takes a Postgres
 * advisory lock for its job first (`job-lock.ts`) and the instance without the
 * lock skips that tick. Webhook delivery and Slack reminders take no lock,
 * because they claim each row before they send it.
 */

import { loggableErrorLine } from "../lib/loggable-error";
import { refreshInstanceSettings } from "../services/instance-settings.service";
import { runAbsenceSyncOnce } from "./absence-sync";
import { runAuditSweepOnce } from "./audit-sweep";
import { runAutomationSyncOnce } from "./automation-sync";
import { runBudgetAlertsOnce } from "./budget-alerts";
import { reportJobFailure, withJobFailureBudget } from "./job-failures";
import { withJobLock } from "./job-lock";
import { runLogRemindersOnce } from "./log-reminders";
import { runSlackRemindersOnce } from "./slack-reminders";
import { runTimerSweepOnce } from "./timer-sweep";
import { runUploadSweepOnce } from "./upload-sweep";
import { runWebhookDeliveryOnce } from "./webhook-delivery";

export interface SchedulerHandle {
	/** Clear the startup timeout and the recurring interval; no new ticks fire after this. */
	stopTimers: () => void;
	isRunning: () => boolean;
	/** Resolves once the in-flight tick (if any) completes; resolves immediately otherwise. */
	waitUntilIdle: () => Promise<void>;
}

export interface SchedulerLogger {
	info: (message: string) => void;
	warn: (message: string) => void;
	error: (message: string) => void;
}

/**
 * Both of this module's tables — the default logger and the job list below —
 * are built by a hoisted function rather than held in a module-scope `const`,
 * and that is load-bearing in the production bundle.
 *
 * `bun build` (Dockerfile) wraps each module in a lazy initializer, and any
 * module that reaches an `--external` package (better-auth, via
 * auth → github.service → ports → automation-sync) becomes an *async* one. This
 * module's initializer therefore suspends at its `await` on the automation-sync
 * import — but the barrel in `index.ts` calls it without awaiting, so
 * `await import("@farmer/core/jobs")` hands out a namespace whose functions are
 * hoisted and callable while its `const`s are still unassigned. A `const JOBS`
 * read at that moment is `undefined`, which is exactly how the web host used to
 * die on startup with "undefined is not an object (evaluating 'JOBS.map')" —
 * silently, since the caller catches and the HTTP server comes up regardless,
 * leaving a deployment with no automation and no reminders at all.
 *
 * Function declarations are hoisted whole, so they cannot be observed
 * half-initialized. Keep it that way: a `const` here is a latent startup crash
 * that only ever reproduces in the built image, never in dev or in tests.
 */
function createDefaultLogger(): SchedulerLogger {
	return {
		info: (message) => {
			console.log(`[INFO] ${message}`);
		},
		warn: (message) => {
			console.log(`[WARNING] ${message}`);
		},
		error: (message) => {
			console.log(`[ERROR] ${message}`);
		},
	};
}

interface SchedulerConfig {
	/** Human name used in log lines, e.g. "Automation sync". */
	name: string;
	/** Env var set to "false" to disable this scheduler (default: enabled). */
	enabledEnv: string;
	/** Env var holding the interval in minutes. */
	intervalEnv: string;
	/** Interval used when intervalEnv is unset. */
	defaultIntervalMinutes: number;
	/** True when the job claims each row before it acts, so two instances
	 *  cannot do the same work and a tick lock would add nothing. */
	claimsRows?: true;
	/** One tick of work; the returned string is logged as the run summary. The
	 *  logger is handed down so a job's own per-item failures land in the same
	 *  stream as the tick summary, rather than in a bare console.error the host's
	 *  formatter never sees. */
	run: (logger: SchedulerLogger) => Promise<string>;
}

function schedulerJobs(): SchedulerConfig[] {
	return [
		{
			name: "Automation sync",
			enabledEnv: "AUTOMATION_SYNC_ENABLED",
			intervalEnv: "AUTOMATION_SYNC_INTERVAL_MINUTES",
			// Twenty minutes is the resolution at which "my meeting showed up as a
			// block" feels automatic. The window is a whole day wide, so a finer
			// interval buys nothing but API calls.
			defaultIntervalMinutes: 20,
			run: async (logger) => {
				const s = await runAutomationSyncOnce(logger);
				return `${String(s.synced)}/${String(s.eligible)} people synced, ${String(s.failed)} failed`;
			},
		},
		{
			name: "Absence sync",
			enabledEnv: "ABSENCE_SYNC_ENABLED",
			intervalEnv: "ABSENCE_SYNC_INTERVAL_MINUTES",
			// Half an hour. Time off changes a few times a day, and each pass makes
			// a handful of absence.io calls for each connected organization.
			defaultIntervalMinutes: 30,
			run: async () => {
				const s = await runAbsenceSyncOnce();
				return `${String(s.synced)}/${String(s.organizations)} organizations synced, ${String(s.failed)} failed`;
			},
		},
		{
			name: "Log reminders",
			enabledEnv: "LOG_REMINDERS_ENABLED",
			intervalEnv: "LOG_REMINDERS_INTERVAL_MINUTES",
			defaultIntervalMinutes: 30,
			run: async () => {
				const s = await runLogRemindersOnce();
				return `${String(s.sent)} sent, ${String(s.skipped)} skipped, ${String(s.failed)} failed (${String(s.eligible)} members)`;
			},
		},
		{
			name: "Slack reminders",
			enabledEnv: "SLACK_REMINDERS_ENABLED",
			intervalEnv: "SLACK_REMINDERS_INTERVAL_MINUTES",
			// Every 15 minutes, because an org may set any quarter hour as a send
			// time (Settings → Reminders). The job decides which day and time it
			// may send on, and a tick with nothing due ends before the compliance
			// queries, so the finer interval costs one settings read per org.
			defaultIntervalMinutes: 15,
			claimsRows: true,
			run: async () => {
				const s = await runSlackRemindersOnce();
				return `${String(s.nudges)} nudges, ${String(s.monthEnd)} month-end, ${String(s.digests)} digests, ${String(s.failed)} failed (${String(s.organizations)} orgs with Slack)`;
			},
		},
		{
			name: "Budget alerts",
			enabledEnv: "BUDGET_ALERTS_ENABLED",
			intervalEnv: "BUDGET_ALERTS_INTERVAL_MINUTES",
			// Every 15 minutes: a PM wants to hear about 80% on the day it happens,
			// and a tick reads the budgeted projects and one ledger query for each
			// distinct window.
			defaultIntervalMinutes: 15,
			run: async () => {
				const s = await runBudgetAlertsOnce();
				return `${String(s.alerts)} alerts to ${String(s.recipients)} recipients, ${String(s.failed)} failed (${String(s.projects)} budgeted projects)`;
			},
		},
		{
			name: "Timer sweep",
			enabledEnv: "TIMER_SWEEP_ENABLED",
			intervalEnv: "TIMER_SWEEP_INTERVAL_MINUTES",
			// Every 15 minutes. The cap it enforces is measured in hours, so the
			// interval only decides how long a dropped timer keeps saying it is
			// running; a tick with nobody timing is one indexed query.
			defaultIntervalMinutes: 15,
			run: async () => {
				const s = await runTimerSweepOnce();
				return `${String(s.dropped)} dropped, ${String(s.failed)} failed (${String(s.running)} running)`;
			},
		},
		{
			name: "Upload sweep",
			enabledEnv: "UPLOAD_SWEEP_ENABLED",
			intervalEnv: "UPLOAD_SWEEP_INTERVAL_MINUTES",
			// Daily. An unused file is at most 1 MB, and each deploy runs a pass
			// shortly after boot anyway.
			defaultIntervalMinutes: 1440,
			run: async (logger) => {
				const s = await runUploadSweepOnce({ logger });
				if (!s.enabled) return "no object store configured";
				return `${String(s.deleted)} deleted, ${String(s.failed)} failed (${String(s.listed)} objects)`;
			},
		},
		{
			name: "Audit sweep",
			enabledEnv: "AUDIT_SWEEP_ENABLED",
			intervalEnv: "AUDIT_SWEEP_INTERVAL_MINUTES",
			// Daily. Retention is counted in days, so a finer interval would only
			// delete the same few rows sooner.
			defaultIntervalMinutes: 1440,
			run: async () => {
				const s = await runAuditSweepOnce();
				return `${String(s.deleted)} deleted`;
			},
		},
		{
			name: "Webhook delivery",
			enabledEnv: "WEBHOOK_DELIVERY_ENABLED",
			intervalEnv: "WEBHOOK_DELIVERY_INTERVAL_MINUTES",
			// One minute. A webhook is the one job here whose latency a person
			// outside this app notices — a receiver is waiting for it — and a tick
			// with an empty outbox costs two indexed queries that return nothing.
			defaultIntervalMinutes: 1,
			claimsRows: true,
			run: async (logger) => {
				const s = await runWebhookDeliveryOnce({ logger });
				if (!s.enabled) return "disabled";
				return `${String(s.succeeded)} delivered, ${String(s.failed)} failed (${String(s.fannedOut)} queued, ${String(s.disabled)} endpoints given up on)`;
			},
		},
	];
}

/** Start every scheduled job. Returns a handle per job that actually started. */
export const startSchedulers = (
	logger: SchedulerLogger = createDefaultLogger(),
): SchedulerHandle[] =>
	schedulerJobs()
		.map((config) => startIntervalScheduler(config, logger))
		.filter((handle): handle is SchedulerHandle => handle !== null);

const startIntervalScheduler = (
	config: SchedulerConfig,
	logger: SchedulerLogger,
): SchedulerHandle | null => {
	if ((process.env[config.enabledEnv] ?? "true") !== "true") {
		logger.info(`${config.name} scheduler disabled (${config.enabledEnv})`);
		return null;
	}

	const intervalMinutes = Number(
		process.env[config.intervalEnv] ?? config.defaultIntervalMinutes,
	);
	if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
		logger.warn(
			`Invalid ${config.intervalEnv} (${String(process.env[config.intervalEnv])}); ${config.name} scheduler not started`,
		);
		return null;
	}

	let running = false;
	let idleWaiters: Array<() => void> = [];
	const tick = async () => {
		if (running) {
			logger.warn(
				`${config.name}: previous run still in progress, skipping tick`,
			);
			return;
		}
		running = true;
		try {
			// A job reads the instance's settings synchronously (the object
			// store, the mail transport, the Slack credentials), so the snapshot
			// is brought up to date first. See `lib/instance-settings.ts`.
			const runTick = async () => {
				await refreshInstanceSettings();
				return withJobFailureBudget(() => config.run(logger));
			};
			if (config.claimsRows) {
				logger.info(`${config.name}: ${await runTick()}`);
			} else {
				const result = await withJobLock(config.name, runTick);
				logger.info(
					`${config.name}: ${result.ran ? result.value : "another instance holds the lock, tick skipped"}`,
				);
			}
		} catch (error) {
			// A Drizzle query error has the SQL and its parameters in its
			// message, and the parameters can hold a token or an email address.
			// `loggableErrorLine` names the class, the code and the constraint.
			logger.error(`${config.name} run failed: ${loggableErrorLine(error)}`);
			reportJobFailure({ job: config.name, error });
		} finally {
			running = false;
			const waiters = idleWaiters;
			idleWaiters = [];
			for (const resolve of waiters) resolve();
		}
	};

	// First pass shortly after boot (don't compete with startup), then on the
	// interval. unref() so these timers never keep the process alive on their own
	// — the HTTP server or the worker's own hold does that.
	const startupDelayMs = Number(
		process.env.SCHEDULER_STARTUP_DELAY_MS ?? 15_000,
	);
	const startupTimer = setTimeout(() => {
		void tick();
	}, startupDelayMs).unref();
	const intervalTimer = setInterval(() => {
		void tick();
	}, intervalMinutes * 60_000).unref();
	logger.info(
		`${config.name} scheduler started (every ${String(intervalMinutes)} min)`,
	);

	return {
		stopTimers: () => {
			clearTimeout(startupTimer);
			clearInterval(intervalTimer);
		},
		isRunning: () => running,
		waitUntilIdle: () =>
			running
				? new Promise<void>((resolve) => {
						idleWaiters.push(resolve);
					})
				: Promise.resolve(),
	};
};

/**
 * Stop every scheduler cleanly: no new ticks, then wait (bounded) for the ones
 * in flight. Shared by the web host's SIGTERM handler and the standalone
 * worker, because "let the current sync finish" is the same problem in both.
 */
export const stopSchedulers = async (
	handles: SchedulerHandle[],
	graceMs: number,
	logger: SchedulerLogger = createDefaultLogger(),
): Promise<void> => {
	if (handles.length === 0) return;
	for (const handle of handles) handle.stopTimers();
	logger.info("Background scheduler timers stopped");

	const graceTimeout = new Promise<void>((resolve) => {
		setTimeout(resolve, graceMs).unref();
	});
	await Promise.race([
		Promise.all(handles.map((h) => h.waitUntilIdle())),
		graceTimeout,
	]);
	if (handles.some((h) => h.isRunning())) {
		logger.warn(
			"A scheduler tick is still in progress after grace period; continuing shutdown anyway",
		);
	} else {
		logger.info("Scheduler ticks (if any) finished cleanly");
	}
};
