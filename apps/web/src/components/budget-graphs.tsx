import { useId } from "react";

import { GraphFrame, SlotBar, Tip } from "#/components/graph-strip.tsx";
import {
	type BudgetSeriesLike,
	burnUpDrawing,
	elapsedPeriods,
	evenPace,
	periodLabel,
	rateDrawing,
} from "#/lib/budget-graph.ts";
import { type BudgetLike, type BudgetTone, budgetHours } from "#/lib/budget.ts";
import { GRAPH_H, GRAPH_W } from "#/lib/graph-strip.ts";

const TONE_VAR = {
	ok: "var(--ok)",
	warn: "var(--warn)",
	bad: "var(--bad)",
} as const satisfies Record<BudgetTone, string>;

/** The budget tile: cumulative hours, the ceiling and the forecast. */
export function BurnUpGraph({
	usage,
	series,
	tone,
}: {
	usage: BudgetLike;
	series: BudgetSeriesLike;
	tone: BudgetTone;
}) {
	const id = useId();
	if (series.periods.length === 0) return null;
	const drawing = burnUpDrawing(usage, series);
	const color = TONE_VAR[tone];
	const elapsed = elapsedPeriods(series);
	return (
		<GraphFrame
			count={series.periods.length}
			tip={(i) => {
				const title = periodLabel(series.unit, series.periods[i]?.start ?? "");
				if (i >= elapsed) return <Tip title={title} line="not yet" />;
				const cum = series.periods
					.slice(0, i + 1)
					.reduce((a, p) => a + p.seconds, 0);
				return (
					<Tip
						title={title}
						line={`${budgetHours(cum)} h of ${budgetHours(usage.budgetSeconds)} h used`}
					/>
				);
			}}
		>
			<defs>
				<linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" stopColor={color} stopOpacity=".22" />
					<stop offset="1" stopColor={color} stopOpacity="0" />
				</linearGradient>
			</defs>
			<line
				x1="0"
				x2={GRAPH_W}
				y1={drawing.ceilingY}
				y2={drawing.ceilingY}
				className="tb-ceiling"
			/>
			<polygon points={drawing.area} fill={`url(#${id})`} />
			<polyline
				points={drawing.line}
				className="tb-line"
				style={{ stroke: color }}
			/>
			{drawing.forecast && (
				<line
					{...drawing.forecast}
					className="tb-forecast"
					style={{ stroke: color }}
				/>
			)}
		</GraphFrame>
	);
}

/** The pace tile: hours per period against the even pace. */
export function RateGraph({
	usage,
	series,
}: {
	usage: BudgetLike;
	series: BudgetSeriesLike;
}) {
	if (series.periods.length === 0) return null;
	const drawing = rateDrawing(usage, series);
	return (
		<GraphFrame
			count={series.periods.length}
			tip={(i) => {
				const p = series.periods[i];
				const title = periodLabel(series.unit, p?.start ?? "");
				if (!p || drawing.bars[i]?.future) {
					return <Tip title={title} line="not yet" />;
				}
				return (
					<Tip
						title={title}
						line={`${budgetHours(p.seconds)} h · even pace ${budgetHours(evenPace(usage, series, i))} h`}
					/>
				);
			}}
			under={drawing.bars.map((b, i) => (
				<SlotBar
					key={series.periods[i]?.start}
					i={i}
					count={drawing.bars.length}
					h={(b.h / GRAPH_H) * 100}
					tone={b.future ? "future" : b.hot ? "hot" : undefined}
				/>
			))}
		>
			<polyline points={drawing.evenLine} className="tb-even" />
			<line
				x1={drawing.todayX}
				x2={drawing.todayX}
				y1="0"
				y2={GRAPH_H}
				className="tb-today"
			/>
		</GraphFrame>
	);
}
