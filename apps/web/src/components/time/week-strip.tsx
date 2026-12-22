import { weekDayMarks } from "@farmer/core/lib/day-marks";
import { Link } from "@tanstack/react-router";

import { formatClock } from "#/lib/format-hours.ts";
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
	tolerancePct,
	firstDay,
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
	/** A day that misses no more than this is not marked short. */
	tolerancePct?: number;
	/** A day before this one is not marked. */
	firstDay?: string;
}) {
	const weekTotal = dates.reduce(
		(sum, date) => sum + (secondsByDay.get(date) ?? 0),
		0,
	);
	const marks =
		dayTargetSeconds == null
			? null
			: weekDayMarks({
					dates: dates.filter((date) => !firstDay || date >= firstDay),
					secondsByDay,
					holidays,
					today,
					daySeconds: dayTargetSeconds,
					tolerancePct,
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
						// By weekday, not date: a week step keeps the cells mounted, and
						// the underscore of the same weekday does not animate.
						key={weekday}
						to="/$orgSlug/time"
						params={{ orgSlug }}
						search={dateSearch(date, today)}
						activeOptions={EXACT_LINK}
						title={holidayName}
						// The active day is marked by a 2px accent underscore sitting on
						// the strip's own hairline, not by a filled tab — the strip is
						// context, and a filled cell would out-weigh the day below it.
						// The `border-b-2 border-transparent` holds the 2px the underscore
						// below sits in, so no row changes height.
						className={cn(
							// No minimum on a phone: seven days have to fit the viewport or
							// the strip becomes a horizontal scroller, and a context bar you
							// have to scroll tells you nothing at a glance.
							"relative min-w-0 flex-1 border-b-2 border-transparent px-1 py-2.5 transition-colors duration-(--dur-fast) sm:min-w-16",
							!isActive && "hover:bg-muted",
						)}
					>
						{/* One underscore per cell, grown in place. A shared-layout one
						    moved with any change of the strip's size (a holiday line,
						    a remount on a week step), not only with the day. Negative
						    insets pull it out to the border box of the border-b-2. */}
						<span
							aria-hidden
							className={cn(
								"absolute -inset-x-1 -bottom-0.5 h-0.5 bg-primary transition-[scale,opacity] duration-(--dur-base) ease-(--ease-out)",
								isActive ? "scale-x-100 opacity-100" : "scale-x-0 opacity-0",
							)}
						/>
						<span className="eyebrow block">{WEEKDAY_LABELS[weekday]}</span>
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
