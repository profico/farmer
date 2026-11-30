import { formatClock } from "#/lib/format-hours.ts";

/** A small label on a timesheet row that absence.io booked. */
export function AbsenceIoMark() {
	return (
		<span
			className="eyebrow shrink-0 rounded-full bg-muted px-1.5 py-0.5"
			title="Booked by absence.io. Change it there."
		>
			absence.io
		</span>
	);
}

/** The note of a row that absence.io booked: text, never a field. */
export function ReadOnlyNote({ note }: { note: string | null }) {
	if (!note) return null;
	return (
		<p className="mt-0.5 py-1 text-sm wrap-anywhere whitespace-pre-wrap text-muted-foreground">
			{note}
		</p>
	);
}

/** The length of a row that absence.io booked. */
export function ReadOnlyDuration({ seconds }: { seconds: number }) {
	return <span className="mono py-1 text-sm">{formatClock(seconds)}</span>;
}
