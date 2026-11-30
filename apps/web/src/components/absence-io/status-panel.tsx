import { WarningCircleIcon } from "@phosphor-icons/react";

import { formatDateKeyLong } from "#/lib/format-date.ts";

import type { AbsenceIoStatus, PersonName } from "./types.ts";

const HELD_BACK_WHY = {
	locked_month: "The month is locked",
	day_full: "The day would pass 24 hours",
} as const;

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

const COUNT_LABELS = {
	added: (n: number) => `${n} added`,
	changed: (n: number) => `${n} changed`,
	removed: (n: number) => `${n} removed`,
	replaced: (n: number) =>
		plural(n, "manual entry replaced", "manual entries replaced"),
	heldBack: (n: number) => `${n} held back`,
	unmatched: (n: number) =>
		plural(n, "person not matched", "people not matched"),
} as const;

const COUNT_KEYS = [
	"added",
	"changed",
	"removed",
	"replaced",
	"heldBack",
	"unmatched",
] as const;

/** What the last pass did: when, the counts, the error, who is not matched. */
export function StatusPanel({
	status,
	personName,
}: {
	status: AbsenceIoStatus;
	personName: PersonName;
}) {
	const counts = status.lastCounts;
	return (
		<div className="grid gap-3 text-sm">
			<p>
				<span className="font-medium">Last sync: </span>
				{status.lastRunAt
					? new Date(status.lastRunAt).toLocaleString()
					: "not yet"}
			</p>
			{status.lastError && (
				<p
					role="alert"
					className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-destructive"
				>
					<WarningCircleIcon className="mt-0.5 size-4 shrink-0" />
					<span>{status.lastError}</span>
				</p>
			)}
			{status.unmapped && (
				<p className="rounded-lg border bg-muted/40 p-3 text-muted-foreground">
					No absence.io reason is mapped, so nothing was synced. Entries that
					absence.io booked stay locked until a reason is mapped again or you
					disconnect.
				</p>
			)}
			{counts && (
				<ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
					{COUNT_KEYS.map((key) => (
						<li key={key}>{COUNT_LABELS[key](counts[key])}</li>
					))}
				</ul>
			)}
			{status.unmatched.length > 0 && (
				<div>
					<p className="font-medium">
						People in absence.io with no Farmer member
					</p>
					<p className="text-muted-foreground">{status.unmatched.join(", ")}</p>
				</div>
			)}
			{status.heldBack.length > 0 && (
				<div>
					<p className="font-medium">Held back</p>
					<ul className="text-muted-foreground">
						{status.heldBack.map((item) => (
							<li key={`${item.userId}|${item.date}`}>
								{personName(item.userId)}, {formatDateKeyLong(item.date)}:{" "}
								{HELD_BACK_WHY[item.why]}
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
}
