import { mapBounded } from "../lib/concurrency";
import { withTimeout } from "../lib/http";
import { loggableError } from "../lib/loggable-error";
import { absenceIoService } from "../services/absence-io.service";
import type { Ctx } from "../services/types";
import { reportJobFailure } from "./job-failures";

export type AbsenceSyncSummary = {
	organizations: number;
	synced: number;
	failed: number;
};

const CONCURRENCY = 4;
const PASS_TIMEOUT_MS = 10 * 60_000;
let passTimeoutMs = PASS_TIMEOUT_MS;

/** Pass nothing to restore the deadline. */
export const setAbsencePassTimeoutForTests = (ms?: number): void => {
	passTimeoutMs = ms ?? PASS_TIMEOUT_MS;
};

const syncOne = async (
	organizationId: string,
	summary: AbsenceSyncSummary,
	now: Date | undefined,
) => {
	// A job's Ctx names no person.
	const ctx: Ctx = { organizationId, userId: "" };
	const timedOut = new Error("absence sync pass timed out");
	try {
		// An abandoned pass keeps running. Its writes lock the organization.
		const result = await withTimeout(
			absenceIoService.syncOrganization(ctx, { now }),
			passTimeoutMs,
			() => timedOut,
		);
		if (result.ok) {
			summary.synced += 1;
			return;
		}
		summary.failed += 1;
		// A repeat of the last error is on the card already.
		if (result.quiet) return;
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
		if (error !== timedOut) return;
		// Bounded too: the stopped pass can still hold the connection's row.
		await withTimeout(
			absenceIoService.recordTimeout(ctx),
			passTimeoutMs,
			() => new Error("could not record the timeout"),
		).catch((cause) => {
			console.error("[absence-sync] record failed", loggableError(cause));
		});
	}
};

// One pass per organization that has an absence.io key, a few at a time, so one
// slow account does not hold up the others. A failure in one organization is
// counted and reported, and the others still run. `syncOrganization` writes
// nothing on a failed read and keeps the error on the connection for the
// settings card, so a repeat is harmless.
export const runAbsenceSyncOnce = async (
	opts: { now?: Date } = {},
): Promise<AbsenceSyncSummary> => {
	const ids = await absenceIoService.connectedOrganizationIds();
	const summary: AbsenceSyncSummary = {
		organizations: ids.length,
		synced: 0,
		failed: 0,
	};
	await mapBounded(ids, CONCURRENCY, (id) => syncOne(id, summary, opts.now));
	return summary;
};
