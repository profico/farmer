import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";

import { GRAPH_H, GRAPH_W } from "#/lib/graph-strip.ts";

type Hover = { i: number; x: number; y: number };

/** The hover layer of a strip graph: a crosshair on the slot under the pointer,
 *  and a tip. The SVG is hidden from a screen reader. The figures above give
 *  the totals, and the tip gives the figure of one slot to a pointer only. */
export function GraphFrame({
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
					y: Math.min(window.innerHeight - 70, e.clientY + 14),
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

export const Tip = ({ title, line }: { title: string; line: string }) => (
	<>
		<b>{title}</b>
		<br />
		{line}
	</>
);
