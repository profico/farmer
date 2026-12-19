import { type BudgetLike, budgetHours } from "#/lib/budget.ts";

/** The drawing `projectBudgetsService.series` returns. */
export type BudgetSeriesLike = {
	unit: "day" | "week" | "month";
	today: string;
	periods: { start: string; seconds: number }[];
};

/** The viewBox of both graphs. The SVG stretches to the tile. */
export const GRAPH_W = 400;
export const GRAPH_H = 100;

const DAY_MS = 86_400_000;
// A month is a 30 day step for the "runs out" estimate only.
const STEP_DAYS = { day: 1, week: 7, month: 30 } as const;

export const elapsedPeriods = (s: BudgetSeriesLike): number =>
	s.periods.filter((p) => p.start <= s.today).length;

export const timePercent = (s: BudgetSeriesLike): number =>
	Math.round((elapsedPeriods(s) / Math.max(1, s.periods.length)) * 100);

const dayMs = (key: string): number => Date.parse(`${key}T00:00:00Z`);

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
	const elapsed = elapsedPeriods(s);
	const n = s.periods.length;
	if (used <= 0 || elapsed === 0 || elapsed >= n) return plain;
	const step = STEP_DAYS[s.unit] * DAY_MS;
	const outMs = dayMs(s.today) + (left / (used / elapsed)) * step;
	const last = s.periods[n - 1];
	const endMs = dayMs(last?.start ?? s.today) + step;
	return outMs < endMs
		? `${plain} · runs out about ${fmtDay(outMs)}`
		: `${plain} · on pace to finish under`;
};

const fixed = (n: number): string => n.toFixed(1);

/** Points for the cumulative line, its area and the dashed forecast. */
export const burnUpDrawing = (usage: BudgetLike, s: BudgetSeriesLike) => {
	const n = s.periods.length;
	const elapsed = elapsedPeriods(s);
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
					y2: y(acc + (acc / elapsed) * (n - elapsed)),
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
export const rateDrawing = (usage: BudgetLike, s: BudgetSeriesLike) => {
	const n = s.periods.length;
	const elapsed = elapsedPeriods(s);
	const even = usage.budgetSeconds / n;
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
