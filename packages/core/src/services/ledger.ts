// The time-entry ledger: one definition of what counts as logged time, and one
// place the org + range + access predicate is written.
//
// Fifteen hand-rolled `sum(durationSeconds) ... groupBy` queries used to spell
// this out separately across reports, close, compliance, unfiled and projects. Three of them disagreed, and the disagreement was visible to
// users: the Tracking tab and the Time tab answered "hours logged this month"
// differently for the same person in the same month.
//
// What varies legitimately between callers is the PROJECTION — which columns,
// which joins, which grouping key. What must not vary is the CLASSIFICATION
// (what is worked time, what is absence, what is unfiled) and the tenancy and
// range predicate. So this module owns the predicate and the scope vocabulary,
// and exposes the two aggregate shapes that were genuinely duplicated. Callers
// with a bespoke projection compose `ledgerWhere` rather than being forced
// through a grouped API that would need every join as a parameter.
//
// Scope only over `timeEntry`.

import {
	and,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";

import { db } from "../db";
import { project, task, timeEntry } from "../db/schema/domain";
import type { Ctx } from "./types";

export type DateRange = { from: string; to: string };

/** Which slice of tracked time a caller means.
 *
 *  `worked`, `absence` and `all` partition the ledger; `project` and `unfiled`
 *  very nearly partition `worked`. Absence carries no project by definition —
 *  the taxonomy guard rejects an absence entry pinned to one — which is what
 *  makes `project` and `unfiled` a split of the rest.
 *
 *  The one gap is the Break built-in logged without a project: worked time
 *  (a rest break is counted within working hours, which is why the day assembler
 *  carves it out of the day's target rather than adding it on top) that is
 *  nonetheless in neither bucket. See `unfiled` below for why. */
export type LedgerScope =
	/** Time the person actually worked, attributed or not. The honest answer to
	 *  "did they log enough hours", because an unfiled meeting is still work. */
	| "worked"
	/** Worked time attributed to a project. What client-facing reporting means:
	 *  absence and unfiled have no client to group under. */
	| "project"
	/** Worked time with no project YET — a synced meeting, a commit fill block,
	 *  an accepted day-assembly suggestion. Real work, not yet attributed, and
	 *  therefore a to-do: this scope feeds the time page's nag and the guard that
	 *  stops a month being finalized while someone still owes an attribution.
	 *
	 *  Which is why the Break built-in is excluded. A break has no project and
	 *  never will — nobody bills a client for lunch — so counting it here nagged
	 *  people to file something unfileable and blocked the close on it. That was
	 *  already reachable through the day assembler's break suggestion; a daily
	 *  recurring break block made it every working day of the month. */
	| "unfiled"
	/** Vacation and Sick Leave. Never counted as worked time. */
	| "absence"
	/** No classification filter. */
	| "all";

export type LedgerFilter = {
	clientId?: string;
	projectId?: string;
	projectIds?: string[];
	taskId?: string;
	userId?: string;
	userIds?: string[];
	/** Restrict to overtime rows. Absent means "both". */
	overtimeOnly?: boolean;
	/** Leave out time on archived projects ("Active projects only"). Needs the
	 *  project join, like `clientId`. */
	activeOnly?: boolean;
	/** Access scope: the project ids the caller may see, or null for unscoped
	 *  (admins). An empty array means "nothing", and is honoured as such. */
	visibleProjectIds?: string[] | null;
	/** The other half of the scope: the people whose entries the caller may
	 *  see wherever they are (themselves, the people they lead). A row passes
	 *  when it is on a visible project OR by a visible person; null is
	 *  unscoped, and both empty is nothing. */
	visibleUserIds?: string[] | null;
	/** Free text, matched against the entry's own note (its `description`).
	 *
	 *  Here rather than in each report because it narrows WHICH ROWS COUNT, and
	 *  a filter that changes a total belongs with the rest of the predicate — a
	 *  summary and the detail behind it must agree about what the search
	 *  matched, and they only do that while one function decides. */
	q?: string;
};

/** Case-insensitive substring match on a note, with LIKE's own wildcards taken
 *  literally.
 *
 *  `%` and `_` are ordinary characters in something a person typed — an entry
 *  note genuinely contains "100%" — so a raw interpolation turns a search into
 *  a wider one silently. Escaped against a backslash, declared with ESCAPE
 *  because Postgres only assumes that character for `like`, not for every
 *  configuration of it. */
const notePredicate = (raw: string): SQL | undefined => {
	const term = raw.trim();
	if (!term) return undefined;
	const escaped = term.replace(/[\\%_]/g, (match) => `\\${match}`);
	return sql`${timeEntry.description} ilike ${`%${escaped}%`} escape '\\'`;
};

// The access arm of the predicate. `undefined` on either side means the caller
// did not scope that axis; `null` means unscoped (Admin) and wins outright.
const accessPredicate = (filter: LedgerFilter): SQL | undefined => {
	const projects = filter.visibleProjectIds;
	const people = filter.visibleUserIds;
	if (projects === undefined && people === undefined) return undefined;
	if (projects === null || people === null) return undefined;
	const arms = [
		projects && projects.length > 0
			? inArray(timeEntry.projectId, projects)
			: undefined,
		people && people.length > 0 ? inArray(timeEntry.userId, people) : undefined,
	].filter((arm): arm is SQL => arm !== undefined);
	if (arms.length === 0) return sql`false`;
	return arms.length === 1 ? arms[0] : or(...arms);
};

/** Whether a scope needs the `task` table joined to be evaluated. Callers
 *  building their own select must add `.innerJoin(task, ...)` when true. */
export const scopeNeedsTaskJoin = (scope: LedgerScope): boolean =>
	scope === "worked" || scope === "unfiled" || scope === "absence";

/** Whether a scope needs the `project` table joined. Only client filtering does. */
export const filterNeedsProjectJoin = (filter: LedgerFilter): boolean =>
	filter.clientId != null || filter.activeOnly === true;

const scopePredicate = (scope: LedgerScope): SQL | undefined => {
	switch (scope) {
		case "worked":
			return eq(task.isAbsence, false);
		case "project":
			// Absence never carries a project, so "has a project" already excludes
			// it — no task join needed for this scope.
			return isNotNull(timeEntry.projectId);
		case "unfiled":
			// `is distinct from` rather than `!=`: system_key is null on every
			// ordinary task, and null != 'break' is null, which would drop the whole
			// unfiled category on the floor.
			return and(
				isNull(timeEntry.projectId),
				eq(task.isAbsence, false),
				sql`${task.systemKey} is distinct from 'break'`,
			);
		case "absence":
			return eq(task.isAbsence, true);
		case "all":
			return undefined;
	}
};

/** The one predicate. Tenancy, range, classification and access scope.
 *
 *  Exported so callers with a bespoke projection compose it instead of
 *  rewriting `eq(org), gte(date, from), lte(date, to)` — which appeared at
 *  eight sites, one of them as raw sql`` rather than drizzle helpers, and one of
 *  which omitted the organization predicate entirely and leaned on the FK. */
export const ledgerWhere = (
	ctx: Ctx,
	range: DateRange,
	scope: LedgerScope,
	filter: LedgerFilter = {},
): SQL | undefined =>
	and(
		eq(timeEntry.organizationId, ctx.organizationId),
		gte(timeEntry.date, range.from),
		lte(timeEntry.date, range.to),
		scopePredicate(scope),
		accessPredicate(filter),
		filter.projectId ? eq(timeEntry.projectId, filter.projectId) : undefined,
		filter.projectIds
			? inArray(timeEntry.projectId, filter.projectIds)
			: undefined,
		filter.clientId ? eq(project.clientId, filter.clientId) : undefined,
		filter.taskId ? eq(timeEntry.taskId, filter.taskId) : undefined,
		filter.userId ? eq(timeEntry.userId, filter.userId) : undefined,
		filter.userIds ? inArray(timeEntry.userId, filter.userIds) : undefined,
		filter.overtimeOnly ? eq(timeEntry.overtime, true) : undefined,
		filter.activeOnly ? eq(project.status, "active") : undefined,
		filter.q ? notePredicate(filter.q) : undefined,
	);

const SECONDS = sql<string>`coalesce(sum(${timeEntry.durationSeconds}), 0)`;

/** Total seconds in a range for a scope. */
export const ledgerTotal = async (
	ctx: Ctx,
	range: DateRange,
	scope: LedgerScope,
	filter: LedgerFilter = {},
): Promise<number> => {
	let q = db.select({ seconds: SECONDS }).from(timeEntry).$dynamic();
	if (scopeNeedsTaskJoin(scope)) {
		q = q.innerJoin(task, eq(timeEntry.taskId, task.id));
	}
	if (filterNeedsProjectJoin(filter)) {
		q = q.innerJoin(project, eq(timeEntry.projectId, project.id));
	}
	const [row] = await q.where(ledgerWhere(ctx, range, scope, filter));
	return Number(row?.seconds ?? 0);
};

/** Seconds per user in a range for a scope, keyed by userId.
 *
 *  Users with no rows are absent from the map rather than present as 0 — the
 *  three call sites this replaces all read it through `?? 0`, and materialising
 *  a zero row would require knowing the cohort, which is the caller's business. */
export const ledgerByUser = async (
	ctx: Ctx,
	range: DateRange,
	scope: LedgerScope,
	filter: LedgerFilter = {},
): Promise<Map<string, number>> => {
	let q = db
		.select({ userId: timeEntry.userId, seconds: SECONDS })
		.from(timeEntry)
		.$dynamic();
	if (scopeNeedsTaskJoin(scope)) {
		q = q.innerJoin(task, eq(timeEntry.taskId, task.id));
	}
	if (filterNeedsProjectJoin(filter)) {
		q = q.innerJoin(project, eq(timeEntry.projectId, project.id));
	}
	const rows = await q
		.where(ledgerWhere(ctx, range, scope, filter))
		.groupBy(timeEntry.userId);
	return new Map(rows.map((r) => [r.userId, Number(r.seconds)]));
};

/** Seconds per calendar day in a range for a scope, keyed by `YYYY-MM-DD`.
 *  Days with no rows are absent from the map. */
export const ledgerByDay = async (
	ctx: Ctx,
	range: DateRange,
	scope: LedgerScope,
	filter: LedgerFilter = {},
): Promise<Map<string, number>> => {
	let q = db
		.select({ date: timeEntry.date, seconds: SECONDS })
		.from(timeEntry)
		.$dynamic();
	if (scopeNeedsTaskJoin(scope)) {
		q = q.innerJoin(task, eq(timeEntry.taskId, task.id));
	}
	if (filterNeedsProjectJoin(filter)) {
		q = q.innerJoin(project, eq(timeEntry.projectId, project.id));
	}
	const rows = await q
		.where(ledgerWhere(ctx, range, scope, filter))
		.groupBy(timeEntry.date);
	return new Map(rows.map((r) => [r.date, Number(r.seconds)]));
};

/** Seconds per project in a range for a scope, keyed by projectId.
 *
 *  Rows with no project are dropped rather than bucketed under "" — the close
 *  overview used to fold all unfiled time into an empty-string key, where it
 *  read as a project total belonging to nothing. Ask for the `unfiled` scope
 *  explicitly if that time is what you want. */
export const ledgerByProject = async (
	ctx: Ctx,
	range: DateRange,
	scope: LedgerScope,
	filter: LedgerFilter = {},
): Promise<Map<string, number>> => {
	let q = db
		.select({ projectId: timeEntry.projectId, seconds: SECONDS })
		.from(timeEntry)
		.$dynamic();
	if (scopeNeedsTaskJoin(scope)) {
		q = q.innerJoin(task, eq(timeEntry.taskId, task.id));
	}
	if (filterNeedsProjectJoin(filter)) {
		q = q.innerJoin(project, eq(timeEntry.projectId, project.id));
	}
	const rows = await q
		.where(ledgerWhere(ctx, range, scope, filter))
		.groupBy(timeEntry.projectId);
	const out = new Map<string, number>();
	for (const r of rows) {
		if (!r.projectId) continue;
		out.set(r.projectId, Number(r.seconds));
	}
	return out;
};

/** Seconds of each person on each project in a range, keyed by projectId, then
 *  by userId. Only time with a project counts. */
export const ledgerByProjectUser = async (
	ctx: Ctx,
	range: DateRange,
	filter: Pick<LedgerFilter, "projectIds" | "userIds">,
): Promise<Map<string, Map<string, number>>> => {
	const rows = await db
		.select({
			projectId: timeEntry.projectId,
			userId: timeEntry.userId,
			seconds: SECONDS,
		})
		.from(timeEntry)
		.where(ledgerWhere(ctx, range, "project", filter))
		.groupBy(timeEntry.projectId, timeEntry.userId);
	const out = new Map<string, Map<string, number>>();
	for (const r of rows) {
		if (!r.projectId) continue;
		const people = out.get(r.projectId) ?? new Map<string, number>();
		people.set(r.userId, Number(r.seconds));
		out.set(r.projectId, people);
	}
	return out;
};
