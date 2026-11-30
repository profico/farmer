import { formatReportHours } from "@farmer/core/lib/report-format";
import { formatDayKey } from "@farmer/core/lib/time";
import { useId, type CSSProperties } from "react";

import { formatClock } from "#/lib/format-hours.ts";
import {
	dayVerdict,
	paceGeometry,
	projectColor,
	type DayVerdict,
	type ProjectGroup,
	type WeekDay,
} from "#/lib/org-home.ts";
import { cn } from "#/lib/utils.ts";

/** What is still to log: stripes on a dashed outline. */
const HATCH: CSSProperties = {
	backgroundImage:
		"repeating-linear-gradient(-45deg, var(--line2) 0 3px, transparent 3px 6px)",
	border: "1px dashed var(--line)",
};

const HOLIDAY_HATCH: CSSProperties = {
	backgroundImage:
		"repeating-linear-gradient(-45deg, color-mix(in oklab, var(--warn) 35%, transparent) 0 3px, transparent 3px 6px)",
	border: "1px dashed var(--warn)",
};

const hours = (seconds: number) =>
	String(Math.round((seconds / 3600) * 10) / 10);

type Segment = { key: string; seconds: number; style: CSSProperties };

/** Today as one bar: a segment per project, the rest of the day hatched. */
export function TodayBar({
	groups,
	noProjectSeconds,
	daySeconds,
}: {
	groups: readonly ProjectGroup[];
	noProjectSeconds: number;
	daySeconds: number;
}) {
	const total =
		groups.reduce((sum, g) => sum + g.seconds, 0) + noProjectSeconds;
	const scale = Math.max(total, daySeconds);
	const segments: Segment[] = groups.map((g, i) => ({
		key: g.projectId,
		seconds: g.seconds,
		style: { background: projectColor(i) },
	}));
	if (noProjectSeconds > 0) {
		segments.push({
			key: "none",
			seconds: noProjectSeconds,
			style: { background: "var(--faint)" },
		});
	}
	if (daySeconds > total) {
		segments.push({
			key: "rest",
			seconds: daySeconds - total,
			style: HATCH,
		});
	}
	if (segments.length === 0) {
		segments.push({ key: "rest", seconds: 1, style: HATCH });
	}
	return (
		<div>
			<div aria-hidden className="flex h-3 gap-0.5">
				{segments.map((s) => (
					<span
						key={s.key}
						className="min-w-0 rounded-[4px]"
						// Grow in proportion to the time; the gaps come off the whole.
						style={{ flex: `${s.seconds} 1 0`, ...s.style }}
					/>
				))}
			</div>
			{scale > 0 && (
				<div className="mono mt-1.5 flex justify-between text-2xs text-faint">
					<span>0</span>
					<span>{hours(scale / 2)}</span>
					<span>{hours(scale)}</span>
				</div>
			)}
		</div>
	);
}

/** The Today tile's caption: who the day went to, on one line. */
export function TodayLegend({
	groups,
	noProjectSeconds,
}: {
	groups: readonly ProjectGroup[];
	noProjectSeconds: number;
}) {
	const items = groups.map((g, i) => ({
		key: g.projectId,
		label: g.label,
		seconds: g.seconds,
		color: projectColor(i),
	}));
	if (noProjectSeconds > 0) {
		items.push({
			key: "none",
			label: "Other",
			seconds: noProjectSeconds,
			color: "var(--faint)",
		});
	}
	if (items.length === 0) return "No entries yet";
	return (
		// Wraps inside a one-line box: an item that does not fit drops out whole
		// instead of squeezing every label to an ellipsis.
		<span className="flex h-[17px] min-w-0 flex-wrap items-center gap-x-3 overflow-hidden">
			{items.slice(0, 3).map((item) => (
				<span
					key={item.key}
					className="flex h-[17px] max-w-full shrink-0 items-center gap-1.5"
				>
					<span
						aria-hidden
						className="size-[7px] shrink-0 rounded-[2px]"
						style={{ background: item.color }}
					/>
					<span className="max-w-[12ch] truncate">{item.label}</span>
					<span className="mono shrink-0 text-foreground">
						{formatClock(item.seconds)}
					</span>
				</span>
			))}
			{items.length > 3 && (
				<span className="shrink-0">+{items.length - 3}</span>
			)}
		</span>
	);
}

const FILL = {
	none: "var(--mut)",
	covered: "var(--faint)",
	ok: "var(--ok)",
	warn: "var(--warn)",
	bad: "var(--bad)",
} satisfies Record<DayVerdict, string>;

function slotFill(d: WeekDay): string {
	return d.isToday ? "var(--primary)" : FILL[dayVerdict(d)];
}

function slotStyle(d: WeekDay, today: string): CSSProperties | null {
	if (d.holiday) return HOLIDAY_HATCH;
	if (d.key > today && d.seconds === 0) return HATCH;
	return null;
}

function DaySlot({
	d,
	index,
	count,
	selected,
	daySeconds,
	today,
	onSelect,
}: {
	d: WeekDay;
	index: number;
	count: number;
	selected: boolean;
	daySeconds: number;
	today: string;
	onSelect: (key: string) => void;
}) {
	const hatch = slotStyle(d, today);
	// A missed past day has no fill to color, so the empty track carries the
	// alarm. Today can be "short" before anything is logged; it stays quiet.
	const missed = !hatch && d.key < today && dayVerdict(d) === "bad";
	const pct =
		daySeconds > 0 ? Math.min(100, (d.seconds / daySeconds) * 100) : 0;
	return (
		<button
			type="button"
			onClick={() => onSelect(d.key)}
			aria-pressed={selected}
			aria-label={`${d.label}, ${formatDayKey(d.key, { year: false })}, ${formatReportHours(d.seconds)}`}
			className="flex min-w-0 flex-1 flex-col outline-none focus-visible:*:first:ring-2 focus-visible:*:first:ring-ring/40"
		>
			<span
				className={cn(
					"block h-3 overflow-hidden rounded-[2px] bg-line2",
					index === 0 && "rounded-l-[4px]",
					index === count - 1 && "rounded-r-[4px]",
				)}
				style={{
					...hatch,
					...(missed && {
						background: "color-mix(in oklab, var(--bad) 30%, transparent)",
					}),
					...(selected && {
						outline: "1.5px solid var(--primary)",
						outlineOffset: 1,
					}),
				}}
			>
				{pct > 0 && (
					<span
						className="block h-full"
						style={{ width: `${pct}%`, background: slotFill(d) }}
					/>
				)}
			</span>
			<span
				className={cn(
					"mt-1.5 truncate text-2xs text-faint",
					d.isToday && "font-semibold text-primary",
				)}
			>
				{d.label}
			</span>
		</button>
	);
}

/** The week as a row of day slots. A weekend day shows only when it has hours
 *  or is the day picked. */
export function WeekTrack({
	perDay,
	selectedDay,
	daySeconds,
	today,
	onSelect,
}: {
	perDay: readonly WeekDay[];
	selectedDay: string;
	daySeconds: number;
	today: string;
	onSelect: (key: string) => void;
}) {
	const shown = perDay.filter(
		(d) => !d.isWeekend || d.seconds > 0 || d.key === selectedDay,
	);
	return (
		<div className="flex h-full gap-[3px]">
			{shown.map((d, i) => (
				<DaySlot
					key={d.key}
					d={d}
					index={i}
					count={shown.length}
					selected={d.key === selectedDay}
					daySeconds={daySeconds}
					today={today}
					onSelect={onSelect}
				/>
			))}
		</div>
	);
}

const PACE_H = 44;

/** Logged minus due, day by day: above the dashed line is ahead, below is
 *  behind. Without a target it is an empty box so the row stays aligned. */
export function MonthPace({ deltas }: { deltas: readonly number[] }) {
	const id = useId().replace(/:/g, "");
	if (deltas.length === 0) {
		return (
			<div className="relative h-full">
				<span className="absolute inset-x-0 top-1/2 border-t border-dashed border-muted-foreground" />
			</div>
		);
	}
	const { zeroY, points } = paceGeometry(deltas, PACE_H);
	const line = points.map((p) => `${p.x},${p.y}`).join(" ");
	const lineTo = points.map((p) => `L${p.x},${p.y}`).join(" ");
	const first = points[0];
	const last = points[points.length - 1];
	const area =
		first && last ? `M${first.x},${zeroY} ${lineTo} L${last.x},${zeroY}Z` : "";
	return (
		<div className="relative h-full">
			<svg
				viewBox={`0 0 100 ${PACE_H}`}
				preserveAspectRatio="none"
				className="size-full overflow-visible"
				aria-hidden
			>
				<defs>
					<clipPath id={`${id}-up`}>
						<rect x="0" y="0" width="100" height={zeroY} />
					</clipPath>
					<clipPath id={`${id}-down`}>
						<rect x="0" y={zeroY} width="100" height={PACE_H - zeroY} />
					</clipPath>
				</defs>
				<path
					d={area}
					clipPath={`url(#${id}-up)`}
					fill="color-mix(in oklab, var(--ok) 22%, transparent)"
				/>
				<path
					d={area}
					clipPath={`url(#${id}-down)`}
					fill="color-mix(in oklab, var(--warn) 22%, transparent)"
				/>
				<line
					x1="0"
					x2="100"
					y1={zeroY}
					y2={zeroY}
					stroke="var(--mut)"
					strokeDasharray="3 3"
					vectorEffect="non-scaling-stroke"
				/>
				{points.length > 1 && (
					<polyline
						points={line}
						fill="none"
						stroke="var(--fg)"
						strokeWidth="1.5"
						strokeLinejoin="round"
						vectorEffect="non-scaling-stroke"
					/>
				)}
			</svg>
			{last && (
				<span
					aria-hidden
					className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary"
					style={{ left: `${last.x}%`, top: `${(last.y / PACE_H) * 100}%` }}
				/>
			)}
		</div>
	);
}
