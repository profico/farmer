import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";

import { absenceIoConnection } from "../db/schema/absence";
import { timeEntry } from "../db/schema/domain";
import { UserFacingError } from "../lib/user-facing-error";
import { ctxDb } from "./db-ctx";
import type { Ctx } from "./types";

/**
 * A manual write to an entry that absence.io booked. A `UserFacingError`, so
 * the REST API answers 422 with this message and the assistant and MCP tools
 * show it to the model as it is.
 */
export class AbsenceIoSyncedEntryError extends UserFacingError {
	constructor() {
		super(
			"This entry comes from absence.io. Change it in absence.io, not in Farmer.",
		);
		this.name = "AbsenceIoSyncedEntryError";
	}
}

const CHUNK = 500;

/** The ids among `ids` that a connected workspace's sync owns: synced rows on
 *  or after the connection's `syncStart`. Empty when the workspace has no
 *  connection. A row before `syncStart` is an ordinary row: the sync no longer
 *  reads that day, so nothing would ever unlock it. */
export const syncedEntryIds = async (
	ctx: Ctx,
	ids: string[],
): Promise<string[]> => {
	const found: string[] = [];
	for (let i = 0; i < ids.length; i += CHUNK) {
		const rows = await ctxDb(ctx)
			.select({ id: timeEntry.id })
			.from(timeEntry)
			.innerJoin(
				absenceIoConnection,
				eq(absenceIoConnection.organizationId, timeEntry.organizationId),
			)
			.where(
				and(
					eq(timeEntry.organizationId, ctx.organizationId),
					inArray(timeEntry.id, ids.slice(i, i + CHUNK)),
					isNotNull(timeEntry.absenceIoId),
					gte(timeEntry.date, absenceIoConnection.syncStart),
				),
			);
		found.push(...rows.map((row) => row.id));
	}
	return found;
};

/** Refuse a manual edit or delete of an entry that absence.io booked. */
export const assertNotSynced = async (
	ctx: Ctx,
	ids: string[],
): Promise<void> => {
	if (ids.length === 0) return;
	if ((await syncedEntryIds(ctx, ids)).length > 0) {
		throw new AbsenceIoSyncedEntryError();
	}
};
