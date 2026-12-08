import { and, eq, isNotNull, notExists, type SQL, sql } from "drizzle-orm";

import { timeEntry } from "../db/schema/domain";
import {
	timeEntryGithubCommit,
	timeEntryGithubPrActivity,
} from "../db/schema/github";
import { ctxDb } from "./context";
import type { Ctx } from "./types";

/** Does every field the calendar owns by default still say what the calendar
 *  last said? A null baseline never matches, which reads as "the person's":
 *  the safe side when nothing is known. */
export const calendarOwnedWhere = and(
	sql`${timeEntry.date} is not distinct from ${timeEntry.syncedDate}`,
	sql`${timeEntry.durationSeconds} is not distinct from ${timeEntry.syncedDurationSeconds}`,
	sql`${timeEntry.description} is not distinct from ${timeEntry.syncedDescription}`,
);

/** Deletes the synced meetings that `where` picks on a full day off.
 *
 *  No tombstone: the person did not delete them, so a cancelled day off gets
 *  them back on the next pass. A meeting the person edited, or one that holds
 *  GitHub evidence, stays. Returns the days that lost a meeting. */
export const takeBackMeetings = (ctx: Ctx, where: SQL | undefined) => {
	const client = ctxDb(ctx);
	return client
		.delete(timeEntry)
		.where(
			and(
				eq(timeEntry.organizationId, ctx.organizationId),
				isNotNull(timeEntry.calendarEventId),
				calendarOwnedWhere,
				where,
				notExists(
					client
						.select({ one: sql`1` })
						.from(timeEntryGithubCommit)
						.where(eq(timeEntryGithubCommit.timeEntryId, timeEntry.id)),
				),
				notExists(
					client
						.select({ one: sql`1` })
						.from(timeEntryGithubPrActivity)
						.where(eq(timeEntryGithubPrActivity.timeEntryId, timeEntry.id)),
				),
			),
		)
		.returning({ userId: timeEntry.userId, date: timeEntry.date });
};
