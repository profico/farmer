import { QUARTER_HOUR_SECONDS } from "./time";

/** A gap shows from a quarter hour up. */
export const GAP_FLOOR_SECONDS = QUARTER_HOUR_SECONDS;

/** The agreed time so far that the person did not track. 0 when on track, null when unknown. */
export const shareGapSeconds = (line: {
	agreedSoFarSeconds: number | null;
	trackedSoFarSeconds: number;
}): number | null =>
	line.agreedSoFarSeconds == null
		? null
		: Math.max(0, line.agreedSoFarSeconds - line.trackedSoFarSeconds);
