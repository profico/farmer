import { type ReactNode, useId, useState } from "react";

import {
	type BudgetSeriesLike,
	burnUpDrawing,
	elapsedPeriods,
	GRAPH_H,
	GRAPH_W,
	periodLabel,
	rateDrawing,
} from "#/lib/budget-graph.ts";
import { type BudgetLike, type BudgetTone, budgetHours } from "#/lib/budget.ts";

const TONE_VAR = {
	ok: "var(--ok)",
	warn: "var(--warn)",
	bad: "var(--bad)",
} as const satisfies Record<BudgetTone, string>;

type Hover = { i: number; x: number; y: number };

/** The hover layer: a crosshair on the period under the pointer, and a tip.
 *  The SVG is decoration, because the figures above say the same in words. */
function GraphFrame({
	count,
	tip,
	children,
}: {
	count: number;
	tip: (i: number) => ReactNode;
	children: ReactNode;
}) {
	const [hover, setHover] = useState<Hover | null>(null);
	return (
		<div
			className="tile-bg"
			onPointerMove={(e) => {
				const r = e.currentTarget.getBoundingClientRect();
				const i = Math.floor(((e.clientX - r.left) / r.width) * count);
				setHover({
					i: Math.max(0, Math.min(count - 1, i)),
					x: Math.min(window.innerWidth - 220, e.clientX + 14),
					y: e.clientY + 14,
				});
			}}
			onPointerLeave={() => setHover(null)}
		>
			<svg
				aria-hidden
				className="size-full"
				viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
				preserveAspectRatio="none"
			>
				{children}
			</svg>
			{hover && (
				<>
					<div
						className="tile-cross"
						style={{ left: `${((hover.i + 0.5) / count) * 100}%` }}
					/>
					<div className="tile-tip" style={{ left: hover.x, top: hover.y }}>
						{tip(hover.i)}
					</div>
				</>
			)}
		</div>
	);
}

const Tip = ({ title, line }: { title: string; line: string }) => (
	<>
		<b>{title}</b>
		<br />
		{line}
	</>
);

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
	const drawing = rateDrawing(usage, series);
	const even = usage.budgetSeconds / series.periods.length;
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
						line={`${budgetHours(p.seconds)} h · even pace ${budgetHours(even)} h`}
					/>
				);
			}}
		>
			{drawing.bars.map((b) => (
				<rect
					key={b.x}
					x={b.x}
					y={b.y}
					width={b.w}
					height={b.h}
					className={
						b.future ? "tb-future" : b.hot ? "tb-bar tb-hot" : "tb-bar"
					}
				/>
			))}
			<line
				x1="0"
				x2={GRAPH_W}
				y1={drawing.evenY}
				y2={drawing.evenY}
				className="tb-even"
			/>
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
