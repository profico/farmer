import type { HolidayLookup } from "./working-day";

// What a working day says under it on the timesheet's week strip and the home
// page's week chart: done, short, or nothing because the week has covered it.
// Pure, because the browser draws it and `bun test` here is the only suite
// that can hold it (apps/web has none).
//
// A day alone cannot tell "forgot to log" from "worked six hours today and ten
// tomorrow" (issue #58), so the week decides. A day under a day's worth is
// `short` only while its week is behind. It is `covered` when the rest of the
// week has made up for it, weekend hours included, as the targets count them.
//
// Past days and today use different yardsticks, on purpose:
//
// - A past day asks the question of the week tile
//   (`complianceService.myTargets`): the week's total through today against a
//   day's worth for each working day strictly before today. A past day is never
//   red beside a tile that says on track.
// - Today also counts its own day's worth. With the tile's yardstick it would
//   go quiet whenever the week was exactly on target, and the "log today" mark
//   would disappear every morning.
//
// Only hours through today count, so time off booked for later in the week
// cannot hide a gap before it. The tile has the same guard.

export type DayMark = "done" | "covered" | "short";

// Monday to Friday, as the hour fund counts them. The key IS the calendar
// day, so its UTC weekday is the day's weekday.
const isWeekday = (dateKey: string) => {
	const weekday = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
	return weekday !== 0 && weekday !== 6;
};

/** What the day is worth, or null when the person owes no day in its month. */
export const dayWorth = (
	rule: {
		daySeconds: number;
		daySecondsByMonth?: ReadonlyMap<string, number | null>;
	},
	date: string,
): number | null => {
	const own = rule.daySecondsByMonth?.get(date.slice(0, 7));
	return own === undefined ? rule.daySeconds : own;
};

/** The marks for one week's days. A day missing from the result is not judged
 *  at all: a weekend, a public holiday, or a day after today. */
export const weekDayMarks = ({
	dates,
	secondsByDay,
	holidays,
	today,
	daySeconds,
	daySecondsByMonth,
	tolerancePct = 0,
	firstDay,
}: {
	/** The week's day keys, in any order. */
	dates: readonly string[];
	/** Everything logged per day — work, breaks and time off, as the targets
	 *  count it. */
	secondsByDay: ReadonlyMap<string, number>;
	holidays: HolidayLookup;
	today: string;
	/** What one working day is worth (`MyTargets.daySeconds`). */
	daySeconds: number;
	/** The worth of a day in each `yyyy-MM`, where it is not `daySeconds`. Null:
	 *  the person owes no day in that month. */
	daySecondsByMonth?: ReadonlyMap<string, number | null>;
	/** A day that misses no more than this share is `done`: a fund that does not
	 *  divide by the working days would else make each 8 h day minutes short. */
	tolerancePct?: number;
	/** Days before this one are not judged: the person had not started. */
	firstDay?: string;
}): Map<string, DayMark> => {
	// Hours on a day that is not owed at all must not cover a short one.
	const owed = dates.flatMap((date) => {
		const seconds = dayWorth({ daySeconds, daySecondsByMonth }, date);
		return date <= today && (!firstDay || date >= firstDay) && seconds != null
			? [{ date, seconds }]
			: [];
	});
	const loggedSoFar = owed.reduce(
		(sum, { date }) => sum + (secondsByDay.get(date) ?? 0),
		0,
	);
	const judged = owed.filter(
		({ date }) => isWeekday(date) && !holidays.has(date),
	);
	const pastTarget = judged
		.filter((day) => day.date < today)
		.reduce((sum, day) => sum + day.seconds, 0);

	const marks = new Map<string, DayMark>();
	for (const { date, seconds } of judged) {
		const target = pastTarget + (date === today ? seconds : 0);
		marks.set(
			date,
			(secondsByDay.get(date) ?? 0) >= seconds * (1 - tolerancePct / 100)
				? "done"
				: loggedSoFar >= target
					? "covered"
					: "short",
		);
	}
	return marks;
};

/** The missing seconds of each `short` day, over whole weeks. */
export const shortSecondsByDay = ({
	dates,
	...rest
}: Omit<Parameters<typeof weekDayMarks>[0], "dates"> & {
	/** Whole weeks, in order. */
	dates: readonly string[];
}): Map<string, number> => {
	const short = new Map<string, number>();
	for (let start = 0; start < dates.length; start += 7) {
		const week = dates.slice(start, start + 7);
		for (const [date, mark] of weekDayMarks({ ...rest, dates: week })) {
			if (mark !== "short") continue;
			const worth = dayWorth(rest, date) ?? 0;
			short.set(date, worth - (rest.secondsByDay.get(date) ?? 0));
		}
	}
	return short;
};
