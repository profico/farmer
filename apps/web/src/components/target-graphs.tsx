import { formatReportHours } from "@farmer/core/lib/report-format";
import { useId } from "react";

import { GraphFrame, SlotBar, Tip } from "#/components/graph-strip.tsx";
import { GRAPH_H } from "#/lib/graph-strip.ts";
import { type DayRow, monthDrawing, weekDrawing } from "#/lib/target-graph.ts";

const TONE_VAR = {
	ok: "var(--ok)",
	warn: "var(--warn)",
	bad: "var(--bad)",
	neutral: "var(--acc)",
} as const;

export type GraphTone = keyof typeof TONE_VAR;

const dayTitle = (date: string) =>
	new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	});

/** The week tile: the logged hours of each day against the day's target. */
export function WeekGraph({
	days,
	today,
	daySeconds,
	tolerancePct,
	firstDay,
	daySecondsByMonth,
}: {
	days: DayRow[];
	today: string;
	daySeconds: number;
	tolerancePct: number;
	firstDay?: string;
	daySecondsByMonth: ReadonlyMap<string, number | null>;
}) {
	const drawing = weekDrawing(
		days,
		today,
		daySeconds,
		tolerancePct,
		firstDay,
		daySecondsByMonth,
	);
	if (!drawing) return null;
	return (
		<GraphFrame
			count={days.length}
			tip={(i) => {
				const d = days[i];
				const bar = drawing.bars[i];
				if (!d || !bar) return null;
				const title = dayTitle(d.date);
				if (bar.future) return <Tip title={title} line="not yet" />;
				const target = d.workingDay
					? `${formatReportHours(daySeconds)} h target`
					: "no target";
				return (
					<Tip
						title={title}
						line={`${formatReportHours(d.loggedSeconds)} h logged · ${target}`}
					/>
				);
			}}
			under={drawing.bars.map((b, i) => (
				<SlotBar
					key={days[i]?.date}
					i={i}
					count={days.length}
					h={b.h}
					tone={b.future ? "future" : b.short ? "short" : undefined}
				/>
			))}
		>
			{drawing.targets.map((t) => (
				<line
					key={t.x1}
					x1={t.x1}
					x2={t.x2}
					y1={t.y}
					y2={t.y}
					className="tb-even"
				/>
			))}
			{drawing.todayX != null && (
				<line
					x1={drawing.todayX}
					x2={drawing.todayX}
					y1="0"
					y2={GRAPH_H}
					className="tb-today"
				/>
			)}
		</GraphFrame>
	);
}

/** The month tile: the cumulative logged hours against the cumulative due. */
export function MonthGraph({
	days,
	today,
	tone,
}: {
	days: DayRow[];
	today: string;
	tone: GraphTone;
}) {
	const id = useId();
	const drawing = monthDrawing(days, today);
	if (!drawing) return null;
	const color = TONE_VAR[tone];
	return (
		<GraphFrame
			edge
			count={days.length}
			tip={(i) => {
				const d = days[i];
				if (!d) return null;
				const title = dayTitle(d.date);
				if (d.date > today) return <Tip title={title} line="not yet" />;
				return (
					<Tip
						title={title}
						line={`${formatReportHours(drawing.logged[i] ?? 0)} h logged · ${formatReportHours(d.monthDueSeconds ?? 0)} h due`}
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
			<polyline points={drawing.due} className="tb-due" />
			<polygon points={drawing.area} fill={`url(#${id})`} />
			<polyline
				points={drawing.line}
				className="tb-line"
				style={{ stroke: color }}
			/>
			{drawing.todayX != null && (
				<line
					x1={drawing.todayX}
					x2={drawing.todayX}
					y1="0"
					y2={GRAPH_H}
					className="tb-today"
				/>
			)}
		</GraphFrame>
	);
}
