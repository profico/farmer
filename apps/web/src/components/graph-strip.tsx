import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { GRAPH_H, GRAPH_W } from "#/lib/graph-strip.ts";
import { popupLayer } from "#/lib/popup-layer.ts";
import { cn } from "#/lib/utils.ts";

type Hover = { i: number; x: number; y: number };

/** The hover layer of a strip graph: a crosshair on the slot under the pointer,
 *  and a tip. The SVG is hidden from a screen reader. The figures above give
 *  the totals, and the tip gives the figure of one slot to a pointer only. */
export function GraphFrame({
	count,
	tip,
	children,
	under,
	edge = false,
}: {
	count: number;
	tip: (i: number) => ReactNode;
	children: ReactNode;
	/** HTML drawn under the SVG, for shapes that must not stretch. */
	under?: ReactNode;
	/** The first slot sits on the left edge and the last on the right, as a
	 *  line does. Otherwise each slot is a band of equal width. */
	edge?: boolean;
}) {
	const [hover, setHover] = useState<Hover | null>(null);
	const at = (i: number) =>
		edge ? i / Math.max(1, count - 1) : (i + 0.5) / count;
	return (
		<div
			className="tile-bg"
			onPointerMove={(e) => {
				const r = e.currentTarget.getBoundingClientRect();
				const f = (e.clientX - r.left) / r.width;
				const i = edge ? Math.round(f * (count - 1)) : Math.floor(f * count);
				setHover({
					i: Math.max(0, Math.min(count - 1, i)),
					x: Math.min(window.innerWidth - 220, e.clientX + 14),
					y: Math.min(window.innerHeight - 70, e.clientY + 14),
				});
			}}
			onPointerLeave={() => setHover(null)}
		>
			{under}
			<svg
				aria-hidden
				className="size-full"
				viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
				preserveAspectRatio="none"
			>
				{children}
			</svg>
			{/* The figures of the hover tip, for a screen reader: the drawing is
			    decoration, and the tip needs a pointer. One row for each slot. */}
			<div className="sr-only">
				<table>
					<tbody>
						{Array.from({ length: count }, (_, i) => (
							<tr key={i}>
								<td>{tip(i)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{hover && (
				<>
					<div
						className="tile-cross"
						style={{ left: `${at(hover.i) * 100}%` }}
					/>
					{/* The popup layer, not <body>: the clientX/Y are viewport pixels,
					    and <body> sits inside the display Scale zoom. The zoom goes on
					    the tip, not on the box that carries left/top. */}
					{createPortal(
						<div
							className="pointer-events-none fixed"
							style={{ left: hover.x, top: hover.y }}
						>
							<div className="tile-tip popup-scaled">{tip(hover.i)}</div>
						</div>,
						popupLayer() ?? document.body,
					)}
				</>
			)}
		</div>
	);
}

/** One thin bar of a bar strip. The one rule for every bar graph: 40% of the
 *  slot, at most 14px, centred, a 4px round top, on the baseline. `h` is a
 *  percent of the strip. It is HTML, because a stretched SVG would stretch the
 *  round top too. Put the bars in `GraphFrame`'s `under`. */
export function SlotBar({
	i,
	count,
	h,
	tone,
}: {
	i: number;
	count: number;
	h: number;
	tone?: "future" | "short" | "hot";
}) {
	return (
		<span
			aria-hidden
			className={cn("tb-day", tone && `tb-day-${tone}`)}
			style={{
				left: `${((i + 0.5) / count) * 100}%`,
				width: `min(${(0.4 / count) * 100}%, 14px)`,
				height: `${h}%`,
			}}
		/>
	);
}

export const Tip = ({ title, line }: { title: string; line: string }) => (
	<>
		<b>{title}</b>
		<br />
		{line}
	</>
);
