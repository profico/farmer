import { QUARTER_HOUR_SECONDS } from "./time";

/** The agreed time so far that the person did not track, from a quarter hour
 *  up. Null when it is smaller or unknown. */
export const shareGapSeconds = (line: {
	agreedSoFarSeconds: number | null;
	trackedSoFarSeconds: number;
}): number | null => {
	if (line.agreedSoFarSeconds == null) return null;
	const gap = line.agreedSoFarSeconds - line.trackedSoFarSeconds;
	return gap >= QUARTER_HOUR_SECONDS ? gap : null;
};
