import type { ReactNode } from "react";

import { Skeleton } from "#/components/ui/skeleton.tsx";

/**
 * The app's loading states.
 *
 * All of them are the same idea: a placeholder cut to the shape of the thing
 * that is arriving, anchored where that thing will start. That is what a spinner
 * in the corner of an empty island could never do — it says "something is
 * happening" without saying *what*, so the page still lands as a surprise and
 * the eye has to re-find the top of it.
 *
 * Widths are hand-picked rather than random: a placeholder that reshuffles on
 * every render draws attention to itself, and `Math.random()` would differ
 * between the server render and the client's, which React would flag as a
 * hydration mismatch.
 */

/** Ragged but fixed line lengths, as a percentage of the row's text column. */
const ROW_WIDTHS = [70, 58, 46, 34, 62, 40] as const;

/**
 * A ruled list: color chip, label, figure — the shape of the entry rows on the
 * timesheet and of most settings lists.
 */
export function ListLoadingSkeleton({ rows = 4 }: { rows?: number }) {
	const widths = ROW_WIDTHS.slice(0, rows);
	return (
		<div>
			{widths.map((width) => (
				<div
					key={width}
					className="flex items-center gap-3 border-t px-3 py-3 first:border-t-0"
				>
					<Skeleton className="size-2.5 shrink-0 rounded-sm" />
					<Skeleton className="h-3 flex-1" style={{ maxWidth: `${width}%` }} />
					<Skeleton className="h-3 w-11 shrink-0" />
				</div>
			))}
		</div>
	);
}

/**
 * A table: a lighter header rule, then rows of a label and right-aligned
 * figures. Used for the report panels, which are all this shape.
 *
 * `cols` counts the figure columns *after* the label, matching how the report
 * tables are built.
 */
export function TableLoadingSkeleton({
	rows = 5,
	cols = 3,
}: {
	rows?: number;
	cols?: number;
}) {
	const widths = ROW_WIDTHS.slice(0, rows);
	const figures = Array.from({ length: cols }, (_, i) => i);
	return (
		<div className="w-full">
			{/* The header rule, at the weight `TableHead` renders — without it the
			    first body row reads as the header and the table appears to shift
			    down by one when the data lands. */}
			<div className="flex items-center gap-6 border-b px-3 py-2.5">
				<Skeleton className="h-2.5 w-24 flex-1" />
				{figures.map((i) => (
					<Skeleton key={i} className="h-2.5 w-12 shrink-0" />
				))}
			</div>
			{widths.map((width) => (
				<div
					key={width}
					className="flex items-center gap-6 border-b px-3 py-3.5 last:border-b-0"
				>
					<div className="flex-1">
						<Skeleton className="h-3" style={{ maxWidth: `${width}%` }} />
					</div>
					{figures.map((i) => (
						<Skeleton key={i} className="h-3 w-12 shrink-0" />
					))}
				</div>
			))}
		</div>
	);
}

/**
 * A whole screen: the eyebrow and title where `PageHeader` puts them, then a
 * list below.
 *
 * This is the app-wide route fallback, so it can't know which screen is coming.
 * It commits to the one thing every `$orgSlug/*` screen does share — a header
 * over a ruled body — rather than guessing at a table or a calendar and being
 * wrong more often than right.
 */
export function PageLoadingSkeleton({ rows = 4 }: { rows?: number }) {
	return (
		<div>
			<Skeleton className="h-2.5 w-28" />
			<div className="mt-3 flex min-h-7 items-center">
				<Skeleton className="h-5 w-48" />
			</div>
			<div className="-mx-(--island-px) mt-7 border-t">
				<ListLoadingSkeleton rows={rows} />
			</div>
		</div>
	);
}

// The nav's rows, named so the keys are stable, each with the width its label
// takes. The two at the foot (Settings and Report a problem) are not drawn —
// they sit against the footer rule, and a placeholder there reads as content
// rather than as chrome waiting.
const NAV_ROWS = [
	{ key: "home", width: 40 },
	{ key: "time", width: 34 },
	{ key: "projects", width: 58 },
	{ key: "reports", width: 52 },
	{ key: "assistant", width: 62 },
];

/**
 * The nav column, as a placeholder.
 *
 * It has to be here rather than reusing `AppSidebar` with empty props: the real
 * column needs the org and the session, and the whole reason this is on screen
 * is that neither has resolved yet.
 *
 * It carries `.app-nav`, so a reader who collapsed the column gets the rail
 * width here too — that rule reads `data-nav` off <html>, which the inline head
 * script has already set by this point (`lib/nav-collapse.ts`). The labels are
 * drawn either way and simply clip, which is the same frame the real column
 * spends before `useNavCollapsed` catches up.
 *
 * The column alone, with no section panel beside it: the panel belongs to
 * Settings and to Chat, and which section is being entered is not yet known —
 * an incoming panel that turns out not to exist is a 240px column that opens
 * and shuts itself, which is worse than one that opens a beat late. It takes
 * neither the hairline nor the darker paper for the same reason: both belong to
 * a column that has a panel beside it.
 */
function NavLoadingSkeleton() {
	return (
		// The geometry is `AppSidebar`'s own: 40px targets and a footer row at
		// `--footer-h`, so the hairline lands where the real one does.
		<div className="app-nav island sticky top-(--frame-pad) hidden h-[calc(100*var(--svh)-2*var(--frame-pad))] shrink-0 flex-col self-stretch overflow-hidden md:flex">
			<div className="flex min-h-0 flex-1 flex-col gap-1 px-2.5 pt-2.5">
				{/* The workspace mark and its name, where the switcher sits. */}
				<div className="flex h-9 shrink-0 items-center gap-2.5 px-2">
					<Skeleton className="size-6.5 shrink-0 rounded-md" />
					<Skeleton className="h-3 w-24" />
				</div>
				<div className="h-1.5 shrink-0" />
				{NAV_ROWS.map(({ key, width }) => (
					<div
						key={key}
						className="flex h-10 shrink-0 items-center gap-2.5 px-2.5"
					>
						<Skeleton className="size-4.5 shrink-0 rounded-sm" />
						<Skeleton className="h-3" style={{ width }} />
					</div>
				))}
			</div>
			<div className="flex h-(--footer-h) shrink-0 items-center gap-2.5 border-t px-4">
				<Skeleton className="size-7 shrink-0 rounded-full" />
				<Skeleton className="h-3 w-20" />
			</div>
		</div>
	);
}

/**
 * The whole app shell, for the moment before the `$orgSlug` layout itself has
 * resolved — the sign-in hand-off, and any workspace switch.
 *
 * Without it that moment renders a lone page skeleton on bare ground: no frame,
 * no sidebar, no gap, because `.app-frame` and the sidebar both live *inside*
 * the layout route's component and a pending layout hasn't rendered it yet. The
 * result read as a different app for a beat rather than as this one loading.
 * Everything here is the shell's own geometry, which is knowable without any
 * data — only the page beside it is a guess.
 */
export function AppShellLoadingSkeleton({
	children,
}: {
	/** The incoming screen's own placeholder; falls back to the generic page. */
	children?: ReactNode;
}) {
	return (
		<div className="app-frame">
			<NavLoadingSkeleton />
			{/* Matches `SidebarInset`: transparent, so the ground shows between the
			    two islands the way it does once the real layout mounts. */}
			<main className="relative flex w-full min-w-0 flex-1 flex-col">
				{children ?? (
					<div className="island island-pad flex-1">
						<PageLoadingSkeleton />
					</div>
				)}
			</main>
		</div>
	);
}

/**
 * The dashboard: a header, a band of three figures each over a 44px picture,
 * and the day's entries beside the month's projects. The generic page
 * placeholder is a header over a ruled list, which is not this screen.
 */
export function DashboardLoadingSkeleton() {
	return (
		<div className="island island-pad flex-1">
			<header className="mb-6">
				<Skeleton className="mb-3 h-2.5 w-52" />
				<div className="flex min-h-7 items-center justify-between gap-4">
					{/* The h1 is 24px; this is its cap height, not its line box. */}
					<Skeleton className="h-5 w-56" />
					<Skeleton className="h-7 w-28 rounded-[8px]" />
				</div>
			</header>

			<div className="-mx-(--island-px) mt-6 grid gap-px border-y bg-line2 @xl/page:grid-cols-3">
				{["today", "this-week", "this-month"].map((key) => (
					<div
						key={key}
						className="min-w-0 bg-background px-(--island-px) py-4"
					>
						<Skeleton className="h-2.5 w-20" />
						{/* The figure is 26px, the picture 44px and the caption 17px: the
						    same stack as a `StatTile`, so nothing shunts when it lands. */}
						<Skeleton className="mt-3 h-[26px] w-24" />
						<Skeleton className="mt-3 h-11 w-full" />
						<Skeleton className="mt-2 h-[17px] w-40 max-w-full" />
					</div>
				))}
			</div>

			<div className="mt-7 grid gap-x-[calc(2*var(--island-px))] gap-y-8 @4xl/page:grid-cols-3">
				<div className="min-w-0 @4xl/page:col-span-2">
					<ListLoadingSkeleton rows={4} />
				</div>
				<div className="min-w-0">
					<Skeleton className="h-2 w-32" />
					<div className="mt-4 flex flex-col gap-3.5">
						{ROW_WIDTHS.slice(0, 4).map((width) => (
							<div key={width}>
								<div className="flex justify-between gap-3">
									<Skeleton className="h-3.5" style={{ width: `${width}%` }} />
									<Skeleton className="h-3.5 w-10 shrink-0" />
								</div>
								<Skeleton className="mt-1.5 h-1.5 w-full rounded-full" />
							</div>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}
