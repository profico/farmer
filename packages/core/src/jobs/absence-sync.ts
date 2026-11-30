import { loggableError } from "../lib/loggable-error";
import { absenceIoService } from "../services/absence-io.service";
import type { Ctx } from "../services/types";
import { reportJobFailure } from "./job-failures";

export type AbsenceSyncSummary = {
	organizations: number;
	synced: number;
	failed: number;
};

// One pass per organization that has an absence.io key, one after the other.
// A failure in one organization is counted and reported, and the others still
// run. `syncOrganization` writes nothing on a failed read and keeps the error
// on the connection for the settings card, so a repeat is harmless.
export const runAbsenceSyncOnce = async (
	opts: { now?: Date } = {},
): Promise<AbsenceSyncSummary> => {
	const ids = await absenceIoService.connectedOrganizationIds();
	const summary: AbsenceSyncSummary = {
		organizations: ids.length,
		synced: 0,
		failed: 0,
	};
	for (const organizationId of ids) {
		// A job's Ctx names no person.
		const ctx: Ctx = { organizationId, userId: "" };
		try {
			const result = await absenceIoService.syncOrganization(ctx, {
				now: opts.now,
			});
			if (result.ok) {
				summary.synced += 1;
				continue;
			}
			summary.failed += 1;
			// A repeat of the last error is on the card already.
			if (result.quiet) continue;
			reportJobFailure({
				job: "absence-sync",
				error: new Error(result.error),
				organizationId,
			});
		} catch (error) {
			summary.failed += 1;
			console.error("[absence-sync] pass failed", {
				organizationId,
				error: loggableError(error),
			});
			reportJobFailure({ job: "absence-sync", error, organizationId });
		}
	}
	return summary;
};
