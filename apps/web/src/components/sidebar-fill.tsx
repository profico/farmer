import { motion, useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";

import { easeOut } from "#/lib/motion.ts";
import { cn } from "#/lib/utils.ts";

/**
 * Which edge the lit row's background grows from: the one the reader came from.
 * Moving down the column fills from the top, moving up fills from the bottom,
 * and the first paint does not fill at all.
 *
 * `null` for a render that changed nothing, which is every render except the
 * one a navigation commits — the fill element does not remount then, so its
 * `initial` is never read again and the answer costs nothing.
 */
export function useFillFrom(
	order: string[],
	active: string | null,
): "top" | "bottom" | null {
	// -1 for a column with nothing lit — the chat panel draws no `panelLink` at
	// all — which compares like any other position, so arriving from it fills
	// downwards and nothing has to special-case it.
	const index = active === null ? -1 : order.indexOf(active);
	// Read during render and written after it: on the render that commits a
	// navigation this still holds where the reader WAS, which is the whole
	// question being asked.
	const previous = useRef<number | null>(null);
	useEffect(() => {
		previous.current = index;
	}, [index]);
	if (previous.current === null || previous.current === index) return null;
	return index > previous.current ? "top" : "bottom";
}

/**
 * The lit row's background.
 *
 * A background ON the row, not a pill that travels between rows. The pill was a
 * `layoutId` shared element, which put an object in the sidebar that existed
 * independently of any row and slid around behind them — and beside the
 * column's own width transition it was a second clock: it measured its
 * destination while `.app-nav` was still at its old width, glided to a box that
 * was no longer there, and snapped. Filling in place has no destination to
 * measure and nothing to keep in step with.
 *
 * `clip-path` rather than `scaleY`, which would squash the corner radius on the
 * way in. The element keeps its own radius and the clip simply uncovers it.
 */
export function ActiveFill({
	from,
	className,
}: {
	from: "top" | "bottom" | null;
	className?: string;
}) {
	// The app's own "Less movement" switch reaches Motion through
	// `MotionGlobalConfig.instantAnimations`; this is the OS preference, which
	// only `useReducedMotion` can see.
	const reduced = useReducedMotion();
	return (
		<motion.span
			aria-hidden
			initial={
				from === null || reduced
					? false
					: {
							clipPath:
								from === "top" ? "inset(0 0 100% 0)" : "inset(100% 0 0 0)",
						}
			}
			animate={{ clipPath: "inset(0 0 0 0)" }}
			// 180ms is `--dur-slow`, and `easeOut` is `--ease-out`. Both are typed
			// here because a Motion transition cannot read a CSS custom property.
			transition={{ duration: 0.18, ease: easeOut }}
			className={cn("absolute inset-0 bg-sidebar-accent", className)}
		/>
	);
}
