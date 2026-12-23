import { z } from "zod";

import type { JsonRecord, JsonValue } from "../lib/json";
import { dayKeyInTz, snapToQuarterHour } from "../lib/time";
import {
	type ApprovalPreview,
	type AssistantTool,
	hours,
	personNameFor,
	projectNameFor,
	weekdayNames,
} from "./assistant-tools";
import { clientsService } from "./clients.service";
import { ctxTimezone } from "./context";
import { filingRulesService } from "./filing-rules.service";
import { githubService } from "./github.service";
import { recurringBlockRulesService } from "./recurring-block-rules.service";
import { tasksService } from "./tasks.service";
import { timeEntriesService } from "./time-entries.service";
import { timersService } from "./timers.service";
import type { Ctx } from "./types";

type Resolve = (
	ctx: Ctx,
	value: string,
	args: JsonRecord,
) => Promise<string | null | undefined>;

/** An absence of somebody else, which the caller may remove. */
const absenceText: Resolve = async (ctx, id) => {
	const row = await timeEntriesService.getRemovableAbsence(ctx, id);
	return [row.person, row.date, hours(row.durationSeconds), row.task].join(
		", ",
	);
};

const entryText: Resolve = async (ctx, id, args) => {
	const row = await timeEntriesService.getOwnDetailed(ctx, id);
	if (!row) return absenceText(ctx, id, args);
	return [
		row.date,
		hours(row.durationSeconds),
		row.task?.name,
		row.project?.name,
		row.description,
	]
		.filter(Boolean)
		.join(", ");
};

const taskName: Resolve = async (ctx, id) => {
	const live = await tasksService.listSelectable(ctx);
	const found =
		live.find((row) => row.id === id) ??
		(await tasksService.listAbsenceTasks()).find((row) => row.id === id);
	return found?.name;
};

const clientName: Resolve = async (ctx, id) =>
	(await clientsService.listAll(ctx)).find((row) => row.id === id)?.name;

const projectName: Resolve = (ctx, id) => projectNameFor(ctx, id, id);

const recurringText: Resolve = async (ctx, id) => {
	const rules = await recurringBlockRulesService.list(ctx);
	const rule = rules.find((row) => row.id === id);
	return rule && (rule.description?.trim() || rule.task?.name);
};

/** `id` of `unarchive` (with a `kind`) or of a filing rule. */
const namedById: Resolve = async (ctx, id, args) => {
	if (args.kind === "project") return projectName(ctx, id, args);
	if (args.kind === "client") return clientName(ctx, id, args);
	if (args.kind === "task") {
		const tasks = await tasksService.listManaged(ctx);
		return tasks.find((row) => row.id === id)?.name;
	}
	const rules = await filingRulesService.list(ctx);
	return rules.find((row) => row.id === id)?.title;
};

const timerText: Resolve = async (ctx, id) => {
	const view = await timersService.get(ctx);
	if (view?.id !== id || !view.here) return null;
	return `${view.taskName}, ${hours(view.elapsedSeconds)}`;
};

const repoName: Resolve = async (ctx, id, args) => {
	const rows = await githubService.listLinkedRepos(ctx, String(args.projectId));
	return rows.find((row) => row.id === id)?.fullName;
};

/** A field's name on the card, and how its id reads. */
const FIELDS = new Map<string, { label: string; resolve?: Resolve }>([
	["timeEntryId", { label: "Entry", resolve: entryText }],
	["timeEntryIds", { label: "Entry", resolve: entryText }],
	["changedEntryId", { label: "Changes entry", resolve: entryText }],
	["projectId", { label: "Project", resolve: projectName }],
	[
		"googleMeetingFallbackProjectId",
		{ label: "Project for other meetings", resolve: projectName },
	],
	["taskId", { label: "Task", resolve: taskName }],
	["targetTaskId", { label: "Task", resolve: taskName }],
	["clientId", { label: "Client", resolve: clientName }],
	[
		"userId",
		{ label: "Person", resolve: (ctx, id) => personNameFor(ctx, id, id) },
	],
	["ruleId", { label: "Rule", resolve: recurringText }],
	["id", { label: "Name", resolve: namedById }],
	["timerId", { label: "Timer", resolve: timerText }],
	["description", { label: "Note" }],
	["durationSeconds", { label: "Hours" }],
	["hoursSoFarSeconds", { label: "Hours so far" }],
	["headStartSeconds", { label: "Head start" }],
	["measuredSeconds", { label: "Measured" }],
	["projectGithubRepoId", { label: "Repository", resolve: repoName }],
	["fundSeconds", { label: "Hours" }],
]);

/** "hourlyPrice" as "Hourly price". */
const humanized = (key: string) => {
	const words = key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
	return words.charAt(0).toUpperCase() + words.slice(1);
};

const commitRef = z.object({ sha: z.string() });
const pullRequestRef = z.object({ number: z.number() });

/** One value that is not an id. */
const plainText = (key: string, value: JsonValue) => {
	if (value === null) return "None";
	if (value === "") return "Empty";
	const flag = z.boolean().safeParse(value);
	if (flag.success) return flag.data ? "Yes" : "No";
	if (key.endsWith("Seconds")) return hours(value);
	const commit = commitRef.safeParse(value);
	if (commit.success) return commit.data.sha.slice(0, 7);
	const pullRequest = pullRequestRef.safeParse(value);
	if (pullRequest.success) return `#${pullRequest.data.number}`;
	const scalar = z.union([z.string(), z.number()]).safeParse(value);
	return scalar.success ? String(scalar.data) : JSON.stringify(value);
};

const repoRef = z.object({ projectGithubRepoId: z.string() });

/** The repository of a commit or pull request. An attach names no project, so
 *  it comes off the entry. */
const refRepo = async (ctx: Ctx, id: string, args: JsonRecord) => {
	const projectId =
		args.projectId ??
		(await timeEntriesService.getOwn(ctx, String(args.timeEntryId)))?.projectId;
	return repoName(ctx, id, { ...args, projectId: projectId ?? null });
};

/** A value as text. An id that cannot be resolved shows as it is. */
const cellText = async (
	ctx: Ctx,
	key: string,
	value: JsonValue,
	args: JsonRecord,
) => {
	const ref = repoRef.safeParse(value);
	if (ref.success) {
		const repoId = ref.data.projectGithubRepoId;
		const repo = await refRepo(ctx, repoId, args).catch(() => null);
		return `${repo ?? repoId} ${plainText(key, value)}`;
	}
	const resolve = FIELDS.get(key)?.resolve;
	const id = z.string().min(1).safeParse(value);
	if (!resolve || !id.success) return plainText(key, value);
	const name = await resolve(ctx, id.data, args).catch(() => null);
	return name ?? id.data;
};

/** The rows of one argument: one per item of a list. */
const argumentRows = async (
	ctx: Ctx,
	key: string,
	value: JsonValue,
	args: JsonRecord,
): Promise<ApprovalPreview["rows"]> => {
	const label = FIELDS.get(key)?.label ?? humanized(key);
	if (key === "daysOfWeek") {
		return [{ id: key, cells: [label, weekdayNames(value)] }];
	}
	const items = Array.isArray(value) && value.length > 0 ? value : [value];
	return Promise.all(
		items.map(async (item, index) => ({
			id: `${key}-${index}`,
			cells: [label, await cellText(ctx, key, item, args)],
		})),
	);
};

/** `stop_timer` is often called with nothing: what it will log is in the timer. */
const stopTimerArgs = async (
	ctx: Ctx,
	args: JsonRecord,
): Promise<JsonRecord> => {
	const view = await timersService.get(ctx);
	if (!view?.here) return args;
	// A measured figure from a form is logged on top of the entry's own hours.
	const measured = z.number().safeParse(args.measuredSeconds);
	// Without one the timer keeps counting until the approval.
	const length: JsonRecord = measured.success
		? {
				durationSeconds: snapToQuarterHour(view.entrySeconds + measured.data),
			}
		: { hoursSoFarSeconds: view.snappedSeconds };
	const logged: JsonRecord = {
		date: view.entryDate ?? dayKeyInTz(view.startedAt, await ctxTimezone(ctx)),
		...(args.durationSeconds === undefined && length),
		projectId: view.projectId,
		taskId: view.taskId,
		description: view.description,
	};
	if (view.timeEntryId) logged.changedEntryId = view.timeEntryId;
	return { ...logged, ...args };
};

const record = z.record(z.string(), z.json());

/** A timer that continues an entry takes these from the entry. */
const startTimerArgs = (args: JsonRecord): JsonRecord => {
	if (!args.timeEntryId) return args;
	const { projectId: _p, taskId: _t, description: _d, ...used } = args;
	return used;
};

/**
 * Every argument of a call as a table, for a card whose tool has no rows of its
 * own. The schema's output is used where it parses, so defaults show too.
 */
export const argumentTable = async (
	ctx: Ctx,
	tool: AssistantTool,
	args: JsonRecord,
): Promise<ApprovalPreview | null> => {
	const parsed = record.safeParse(tool.schema.safeParse(args).data);
	const given = parsed.success ? parsed.data : args;
	const used = tool.name === "start_timer" ? startTimerArgs(given) : given;
	const shown =
		tool.name === "stop_timer"
			? await stopTimerArgs(ctx, used).catch(() => used)
			: used;
	const rows = await Promise.all(
		Object.entries(shown).map(([key, value]) =>
			argumentRows(ctx, key, value, shown),
		),
	);
	if (rows.length === 0) return null;
	return { columns: ["Field", "Value"], rows: rows.flat() };
};
