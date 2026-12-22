import { weekDayMarks } from "@farmer/core/lib/day-marks";
import type { MyDays } from "@farmer/core/services";

import { fixed, GRAPH_H, GRAPH_W } from "#/lib/graph-strip.ts";

export type DayRow = MyDays["days"][number];

/** The days of one period, from `from` to `to`. */
export const daysIn = (days: DayRow[], from: string, to: string): DayRow[] =>
	days.filter((d) => d.date >= from && d.date <= to);

// The first day sits on the left edge and the last on the right, so the
// month's curves fill the strip and end at its width.
const dayX = (i: number, n: number) =>
	n < 2 ? GRAPH_W / 2 : (i / (n - 1)) * GRAPH_W;

/** Bars for the logged hours of each day, a dashed target on each working day
 *  from `firstDay`, and the today line. A past day is `short` only as the week strip marks it. */
export const weekDrawing = (
	days: DayRow[],
	today: string,
	daySeconds: number,
	tolerancePct?: number,
	firstDay?: string,
	daySecondsByMonth?: ReadonlyMap<string, number | null>,
) => {
	const n = days.length;
	// A day's worth of 0 h leaves nothing to scale by: no graph.
	if (n === 0 || daySeconds <= 0) return null;
	const marks = weekDayMarks({
		dates: days.map((d) => d.date),
		secondsByDay: new Map(days.map((d) => [d.date, d.loggedSeconds])),
		holidays: {
			has: (date) => days.some((d) => d.date === date && !d.workingDay),
		},
		today,
		daySeconds,
		tolerancePct,
		firstDay,
		daySecondsByMonth,
	});
	const top = Math.max(daySeconds, ...days.map((d) => d.loggedSeconds)) * 1.25;
	const y = (v: number) => GRAPH_H - (v / top) * GRAPH_H;
	const slot = GRAPH_W / n;
	const todayIndex = days.findIndex((d) => d.date === today);
	return {
		bars: days.map((d) => {
			const future = d.date > today;
			const short = !future && d.date < today && marks.get(d.date) === "short";
			// Height as a percent of the strip: the bars are HTML, because a
			// stretched SVG would also stretch their rounded tops. An empty short
			// day keeps a stub, or its colour would not show.
			const own = (d.loggedSeconds / top) * 100;
			const h = future ? 0 : short ? Math.max(3, own) : own;
			return { h, future, short };
		}),
		targets: days.flatMap((d, i) =>
			d.workingDay && (!firstDay || d.date >= firstDay)
				? [{ x1: i * slot, x2: (i + 1) * slot, y: y(daySeconds) }]
				: [],
		),
		todayX: todayIndex < 0 ? null : (todayIndex + 1) * slot,
	};
};

/** The logged hours so far as a line and an area, the due curve whole, and the
 *  today line. Null when the month has no target, or a target of 0 h. */
export const monthDrawing = (days: DayRow[], today: string) => {
	const n = days.length;
	const target = days.at(-1)?.monthDueSeconds ?? null;
	if (target == null || target <= 0 || n === 0) return null;
	let acc = 0;
	const logged = days
		.filter((d) => d.date <= today)
		.map((d) => (acc += d.loggedSeconds));
	const top = Math.max(target, acc) * 1.18;
	const y = (v: number) => GRAPH_H - (v / top) * GRAPH_H;
	const pts = (values: number[]) =>
		values.map((v, i) => `${fixed(dayX(i, n))},${fixed(y(v))}`).join(" ");
	const lastX = fixed(dayX(Math.max(0, logged.length - 1), n));
	const line = pts(logged);
	return {
		line,
		area: `${line} ${lastX},${GRAPH_H} ${fixed(dayX(0, n))},${GRAPH_H}`,
		due: pts(days.map((d) => d.monthDueSeconds ?? 0)),
		todayX:
			logged.length > 0 && logged.length < n
				? dayX(logged.length - 1, n)
				: null,
		logged,
	};
};
