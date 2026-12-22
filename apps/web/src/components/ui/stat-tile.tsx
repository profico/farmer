import { type ReactNode, useRef, useState } from "react";

import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/components/ui/tooltip.tsx";
import { cn } from "#/lib/utils.ts";

/**
 * The target band: one cell per period, side by side between two hairlines,
 * each with a thin meter under its caption.
 *
 * The home page and the timesheet both show "this week" and "this month"
 * against the fund. They used to say it two different ways — the home page in
 * a stack of `TargetBlock`s inside a 26rem column, the timesheet in a one-line
 * strip in type sizes that existed nowhere else — so the same two numbers were
 * set differently on two screens a tab apart. One component, one look.
 *
 * **Its borders are `PageSection`'s borders.** The band bleeds to the island's
 * edge and pads its content back, exactly as every hairline-separated band on
 * every other screen does; `--line` closes the band and `--line2` divides the
 * cells inside it, which is the app's one rule for which hairline does which
 * job. Nothing here invents a border of its own.
 *
 * **The cells are divided by a 1px GAP over the band's own background**, not by
 * `divide-x`/`divide-y`. `divide-*` puts a border on every child but the first,
 * which is one rule per DOM position and therefore only correct while the grid
 * is a single row or a single column; a four-cell band wraps to 2x2 on a
 * tablet, where it drew a stray vertical rule down the left edge of the second
 * row and no rule between the rows at all. A gap is drawn by the GRID, so it
 * follows whatever arrangement each breakpoint asks for.
 */

/** Per-column-count metrics, handed to the cells as custom properties: a denser
 *  band pads less and sets its figures smaller. Two and three are the numbers
 *  the band has always used, so those screens are unchanged.
 *
 *  **The counts are container queries, not viewport ones** (`@…/page`, declared
 *  on `SidebarInset`). A cell holds a figure, a status pill and a caption, and
 *  needs about 11rem to do it; what decides whether three of those fit is the
 *  band's own width, which is the window MINUS the nav column. On the viewport
 *  these went three-across at 640px, where the band is 380px — three figures in
 *  a row, each clipped mid-digit. */
const COLUMNS = {
	2: "@xl/page:grid-cols-2 [--stat-tile-px:var(--island-px)] [--stat-value-size:26px]",
	3: "@xl/page:grid-cols-3 [--stat-tile-px:var(--island-px)] [--stat-value-size:26px]",
	4: "@xl/page:grid-cols-2 @4xl/page:grid-cols-4 [--stat-tile-px:1.5rem] [--stat-value-size:22px]",
} as const satisfies Record<2 | 3 | 4, string>;

export function StatTiles({
	children,
	className,
	columns = 3,
}: {
	children: ReactNode;
	className?: string;
	columns?: 2 | 3 | 4;
}) {
	return (
		<div
			data-slot="stat-tiles"
			className={cn(
				"-mx-(--island-px) grid gap-px border-y border-line bg-line2",
				COLUMNS[columns],
				className,
			)}
		>
			{children}
		</div>
	);
}

/** The tone of a cell's meter. `neutral` is the accent. */
type Tone = "neutral" | "ok" | "warn" | "bad";

const TONE_FILL = {
	neutral: "bg-primary",
	ok: "bg-ok",
	warn: "bg-warn",
	bad: "bg-bad",
} as const satisfies Record<Tone, string>;

/** One line. When it is cut off, a hover shows all of it. */
function TileCaption({ children }: { children: ReactNode }) {
	const line = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	return (
		<Tooltip
			open={open}
			onOpenChange={(next) => {
				const el = line.current;
				setOpen(next && el != null && el.scrollWidth > el.clientWidth);
			}}
		>
			<TooltipTrigger
				render={
					<div
						ref={line}
						className="mt-2 h-[17px] truncate text-xs text-muted-foreground"
					/>
				}
			>
				{children}
			</TooltipTrigger>
			{/* Hidden from a screen reader: the line itself already has the full text. */}
			<TooltipContent aria-hidden side="bottom">
				<span className="text-muted-foreground">{children}</span>
			</TooltipContent>
		</Tooltip>
	);
}

export function StatTile({
	label,
	aside,
	value,
	caption,
	/** 0 to 100, drawn as the meter. `null` draws the track only; omitted draws
	 *  no meter, for a figure that is not a fraction of anything. */
	percent,
	tone = "neutral",
	visual,
	graph,
	className,
}: {
	label: ReactNode;
	/** The far right of the label row: a status pill. */
	aside?: ReactNode;
	value: ReactNode;
	caption?: ReactNode;
	percent?: number | null;
	tone?: Tone;
	/** A 44px picture between the figure and the caption. Replaces the meter. */
	visual?: ReactNode;
	/** A strip under the caption, edge to edge. Replaces the meter. */
	graph?: ReactNode;
	className?: string;
}) {
	// Three answers, not two: a figure with a target draws a fill, a figure whose
	// target is missing draws the empty track (so the cells in one row stay the
	// same height), and a figure that is a fraction of nothing — a date, a count,
	// a project's all-time hours — draws no meter at all.
	const shown = percent == null ? null : Math.max(0, Math.min(100, percent));
	return (
		<div
			data-slot="stat-tile"
			className={cn(
				"flex min-w-0 flex-col bg-background px-4 py-4 sm:px-(--stat-tile-px)",
				className,
			)}
		>
			{/* Held open whether or not there is a pill, so the figures in a row
			    sit on one baseline. */}
			<div className="flex min-h-5 items-center justify-between gap-2">
				<span className="eyebrow">{label}</span>
				{aside}
			</div>
			{/* Mono, like every other figure in the app: the serif names things and
			    the mono measures them (see `Metric`). */}
			<div
				className="mono mt-2.5"
				style={{
					fontSize: "var(--stat-value-size, 26px)",
					lineHeight: 1,
					letterSpacing: "-0.04em",
				}}
			>
				{value}
			</div>
			{visual != null && <div className="mt-3 h-11 min-w-0">{visual}</div>}
			{/* One fixed row whether or not there is a caption, so the cells in a
			    row are the same height and their meters land on one line. */}
			<TileCaption>{caption}</TileCaption>
			{graph != null && (
				<div className="-mx-4 -mb-4 mt-3 h-[68px] overflow-hidden sm:-mx-(--stat-tile-px)">
					{graph}
				</div>
			)}
			{visual == null && graph == null && percent !== undefined && (
				<div className="mt-3 h-[3px] overflow-hidden rounded-full bg-line2">
					{shown != null && (
						<span
							className={cn(
								"rail-fill block h-full rounded-full",
								TONE_FILL[tone],
							)}
							style={{ width: `${shown}%` }}
						/>
					)}
				</div>
			)}
		</div>
	);
}

/** The lesser figure trailing a big one: "8,00<Of>/ 40,00</Of>". Always the
 *  body face, so the mono is kept for the figure that matters. */
export function Of({ children }: { children: ReactNode }) {
	return (
		// A margin, not a space: the value row is flex, and a flex item drops
		// its leading space.
		<span className="ml-1 font-sans text-[13px] font-normal tracking-normal text-muted-foreground">
			{children}
		</span>
	);
}
