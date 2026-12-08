import { weekDayMarks } from "@farmer/core/lib/day-marks";
import { Link } from "@tanstack/react-router";
import { motion } from "motion/react";

import { formatClock } from "#/lib/format-hours.ts";
import { springLayout } from "#/lib/motion.ts";
import { dateSearch, EXACT_LINK } from "#/lib/time-search.ts";
import { cn } from "#/lib/utils.ts";

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// The seven-day context bar above the Day view. It exists so a person filling in
// Tuesday can see, without navigating, that Thursday is still empty — which is
// the whole reason Harvest puts it there and the single biggest thing our Day
// view was missing.
export function WeekStrip({
	orgSlug,
	dates,
	activeDate,
	secondsByDay,
	holidays,
	today,
	dayTargetSeconds,
}: {
	orgSlug: string;
	dates: string[];
	activeDate: string;
	secondsByDay: Map<string, number>;
	holidays: Map<string, string>;
	/** The day the page treats as today. With `dayTargetSeconds`,
	 *  it says how far a past or present working day is from a
	 *  day's worth, unless the rest of its week has made up for it
	 *  (`@farmer/core/lib/day-marks`). */
	today: string;
	/** Omitted for people the day's worth does not apply to. */
	dayTargetSeconds?: number | null;
}) {
	const weekTotal = dates.reduce(
		(sum, date) => sum + (secondsByDay.get(date) ?? 0),
		0,
	);
	const marks =
		dayTargetSeconds == null
			? null
			: weekDayMarks({
					dates,
					secondsByDay,
					holidays,
					today,
					daySeconds: dayTargetSeconds,
				});

	return (
		// `overflow-y-clip` is load-bearing, not tidying. Tailwind's
		// `overflow-x-auto` sets one axis, and CSS then computes the other from
		// `visible` to `auto` — so this strip is a VERTICAL scroller too, and any
		// sub-pixel of height (the active day's 2px underscore below, a fractional
		// line box at a zoomed scale) puts a real scrollbar down its right edge, on
		// top of the week total. `clip` with a margin refuses to scroll on that
		// axis while still drawing the underscore that sits in the border.
		<div className="-mx-(--island-px) flex items-stretch gap-1 overflow-x-auto overflow-y-clip border-b px-(--island-px) [overflow-clip-margin:4px]">
			{dates.map((date) => {
				const seconds = secondsByDay.get(date) ?? 0;
				const isActive = date === activeDate;
				const holidayName = holidays.get(date);
				const mark = marks?.get(date);
				const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
				return (
					<Link
						// By weekday, not date: a week step keeps the cells mounted, so
						// the underscore does not fly in from an unmounted cell.
						key={weekday}
						to="/$orgSlug/time"
						params={{ orgSlug }}
						search={dateSearch(date, today)}
						activeOptions={EXACT_LINK}
						title={holidayName}
						// The active day is marked by a 2px accent underscore sitting on
						// the strip's own hairline, not by a filled tab — the strip is
						// context, and a filled cell would out-weigh the day below it.
						//
						// The underscore is drawn by the shared-layout span below rather
						// than by this element's own border, so stepping to another day
						// slides it instead of blinking it off one cell and on at another.
						// The `border-b-2 border-transparent` stays to hold the 2px the
						// underscore sits in, so no row changes height.
						className={cn(
							// No minimum on a phone: seven days have to fit the viewport or
							// the strip becomes a horizontal scroller, and a context bar you
							// have to scroll tells you nothing at a glance.
							"relative min-w-0 flex-1 border-b-2 border-transparent px-1 py-2.5 transition-colors duration-(--dur-fast) sm:min-w-16",
							!isActive && "hover:bg-muted",
						)}
					>
						{isActive && (
							<motion.span
								aria-hidden
								layoutId="week-strip-active-day"
								// Same shared-element move, same spring, as the Day/Week/Month
								// pill in the SegmentedControl directly above this strip —
								// `reducedMotion="user"` on the root <MotionConfig> makes it
								// jump instead of glide. Negative insets pull it back out to
								// the border box the border-b-2 used to occupy.
								transition={springLayout}
								className="absolute -inset-x-1 -bottom-0.5 h-0.5 bg-primary"
							/>
						)}
						<span className="eyebrow block">
							{WEEKDAY_LABELS[weekday]}
						</span>
						<span
							className={cn(
								"mono mt-1 block text-sm",
								seconds > 0 ? "text-muted-foreground" : "text-faint",
								isActive && "text-foreground",
							)}
						>
							{formatClock(seconds)}
						</span>
						{holidayName && (
							<span className="mt-1 block truncate text-2xs text-warn">
								{holidayName}
							</span>
						)}
						{/* A covered day says nothing. A mark here is either a day's worth
						    or something to do, and a day the week has made up for is
						    neither — the targets above carry the week's number. */}
						{mark === "done" && (
							<span className="mt-1 block text-2xs text-ok">done</span>
						)}
						{mark === "short" && dayTargetSeconds != null && (
							<span className="mt-1 block text-2xs text-bad">
								{formatClock(dayTargetSeconds - seconds)} short
							</span>
						)}
					</Link>
				);
			})}
			{/* The week total is what would push the seventh day off a phone, and
			    the Week tab is one tap away — so it's a desktop affordance. */}
			<div className="ml-auto hidden min-w-24 flex-col justify-center py-2.5 pl-4 text-right sm:flex">
				<span className="eyebrow">Week total</span>
				<span className="mono mt-1 text-sm">{formatClock(weekTotal)}</span>
			</div>
		</div>
	);
}
