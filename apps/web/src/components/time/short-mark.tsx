import { formatClock } from "#/lib/format-hours.ts";

/** "3:00 short" under a day, as the week strip marks it. */
export function ShortMark({ seconds }: { seconds: number | undefined }) {
	if (!seconds) return null;
	return (
		<span className="mt-1 block font-sans text-2xs text-bad">
			{formatClock(seconds)} short
		</span>
	);
}
