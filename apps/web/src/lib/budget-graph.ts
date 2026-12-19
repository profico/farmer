import { type BudgetLike, budgetHours } from "#/lib/budget.ts";

/** The drawing `projectBudgetsService.series` returns. */
export type BudgetSeriesLike = {
	unit: "day" | "week" | "month";
	today: string;
	/** The last day of the window. The last period runs to it. */
	end: string;
	/** The last day of the planned schedule. */
	scheduleEnd: string;
	periods: { start: string; seconds: number }[];
};

/** The viewBox of both graphs. The SVG stretches to the tile. */
export const GRAPH_W = 400;
export const GRAPH_H = 100;

const DAY_MS = 86_400_000;

export const elapsedPeriods = (s: BudgetSeriesLike): number =>
	s.periods.filter((p) => p.start <= s.today).length;

const dayMs = (key: string): number => Date.parse(`${key}T00:00:00Z`);

const daysBetween = (from: string, to: string): number =>
	(dayMs(to) - dayMs(from)) / DAY_MS;

const periodDays = (s: BudgetSeriesLike, i: number): number => {
	const start = s.periods[i]?.start ?? s.today;
	return daysBetween(start, s.periods[i + 1]?.start ?? addOneDay(s.end));
};

const addOneDay = (key: string): string =>
	new Date(dayMs(key) + DAY_MS).toISOString().slice(0, 10);

/** The periods that have gone, the current one by the share of it that has
 *  passed. A rate from a whole period would be too low early in a period. */
export const elapsedShare = (s: BudgetSeriesLike): number => {
	const done = elapsedPeriods(s);
	if (done === 0) return 0;
	const start = s.periods[done - 1]?.start ?? s.today;
	const share = (daysBetween(start, s.today) + 1) / periodDays(s, done - 1);
	return done - 1 + Math.min(1, share);
};

/** Periods in the planned schedule, for the even pace. */
export const plannedPeriods = (s: BudgetSeriesLike): number =>
	Math.max(1, s.periods.filter((p) => p.start <= s.scheduleEnd).length);

const fmtDay = (ms: number): string =>
	new Date(ms).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	});

export const periodLabel = (
	unit: BudgetSeriesLike["unit"],
	start: string,
): string => {
	if (unit === "month") {
		return new Date(dayMs(start)).toLocaleDateString("en-GB", {
			month: "long",
			timeZone: "UTC",
		});
	}
	return `${unit === "week" ? "Week of " : ""}${fmtDay(dayMs(start))}`;
};

/** "X h left · runs out about D", "X h left · on pace to finish under" or
 *  "X h over". Only a plain "X h left" when there is no rate or no time left. */
export const forecastCaption = (
	usage: BudgetLike,
	s: BudgetSeriesLike,
): string => {
	const { remainingSeconds: left, usedSeconds: used } = usage;
	if (left < 0) return `${budgetHours(-left)} h over`;
	const plain = `${budgetHours(left)} h left`;
	const share = elapsedShare(s);
	const n = s.periods.length;
	if (used <= 0 || share === 0 || elapsedPeriods(s) >= n) return plain;
	// The window is n periods of the same average length in days.
	const stepDays = (daysBetween(s.periods[0]?.start ?? s.today, s.end) + 1) / n;
	const outMs = dayMs(s.today) + (left / (used / share)) * stepDays * DAY_MS;
	return outMs < dayMs(s.end) + DAY_MS
		? `${plain} · runs out about ${fmtDay(outMs)}`
		: `${plain} · on pace to finish under`;
};

const fixed = (n: number): string => n.toFixed(1);

/** Points for the cumulative line, its area and the dashed forecast. */
export const burnUpDrawing = (usage: BudgetLike, s: BudgetSeriesLike) => {
	const n = s.periods.length;
	const elapsed = elapsedPeriods(s);
	const share = elapsedShare(s);
	const top = Math.max(usage.budgetSeconds, usage.usedSeconds) * 1.18;
	const x = (i: number) => (i / n) * GRAPH_W;
	const y = (v: number) => GRAPH_H - (v / top) * GRAPH_H;
	let acc = 0;
	const pts: [number, number][] = [[0, y(0)]];
	s.periods.slice(0, elapsed).forEach((p, i) => {
		acc += p.seconds;
		pts.push([x(i + 1), y(acc)]);
	});
	const line = pts.map(([px, py]) => `${fixed(px)},${fixed(py)}`).join(" ");
	const forecast =
		elapsed > 0 && elapsed < n
			? {
					x1: x(elapsed),
					y1: y(acc),
					x2: GRAPH_W,
					y2: y(acc + (acc / share) * (n - elapsed)),
				}
			: null;
	return {
		ceilingY: y(usage.budgetSeconds),
		line,
		area: `${line} ${fixed(x(elapsed))},${GRAPH_H} 0,${GRAPH_H}`,
		forecast,
	};
};

/** Bars for hours per period, the even-pace line and the today line. */
export const evenPace = (usage: BudgetLike, s: BudgetSeriesLike): number =>
	usage.budgetSeconds / plannedPeriods(s);

export const rateDrawing = (usage: BudgetLike, s: BudgetSeriesLike) => {
	const n = s.periods.length;
	const elapsed = elapsedPeriods(s);
	const even = evenPace(usage, s);
	const top =
		Math.max(even, ...s.periods.slice(0, elapsed).map((p) => p.seconds)) * 1.25;
	const slot = GRAPH_W / n;
	const gap = Math.min(2, slot * 0.3);
	const bars = s.periods.map((p, i) => {
		const future = i >= elapsed;
		const h = future ? 1.5 : (p.seconds / top) * GRAPH_H;
		return {
			x: i * slot + gap / 2,
			y: GRAPH_H - h,
			w: slot - gap,
			h,
			future,
			hot: !future && p.seconds > even,
		};
	});
	return {
		bars,
		evenY: GRAPH_H - (even / top) * GRAPH_H,
		todayX: (elapsed / n) * GRAPH_W,
	};
};
