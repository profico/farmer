import { useQuery } from "@tanstack/react-query";

import { BurnUpGraph, RateGraph } from "#/components/budget-graphs.tsx";
import { StatusPill } from "#/components/status-pill.tsx";
import { Of, StatTile, StatTiles } from "#/components/ui/stat-tile.tsx";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "#/components/ui/tooltip.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { type BudgetSeriesLike, forecastCaption } from "#/lib/budget-graph.ts";
import {
	type BudgetLike,
	type BudgetTone,
	budgetHours,
	budgetLeftLine,
	budgetMoney,
	budgetPercent,
	budgetTone,
	type BudgetVerdict,
	budgetVerdict,
	budgetVerdictLine,
	budgetWindowLabel,
} from "#/lib/budget.ts";
import { cn } from "#/lib/utils.ts";
import {
	projectBudgetQuery,
	projectShareLinesQuery,
} from "#/queries/projects.ts";

const FILL = {
	ok: "bg-ok",
	warn: "bg-warn",
	bad: "bg-bad",
} as const satisfies Record<BudgetTone, string>;

export const TEXT = {
	ok: "text-muted-foreground",
	warn: "text-warn",
	bad: "text-bad",
} as const satisfies Record<BudgetTone, string>;

export const TONE_WORD = {
	ok: "On track",
	warn: "Running low",
	bad: "Over budget",
} as const satisfies Record<BudgetTone, string>;

/** A thin bar. The fill stops at the end of the track when over budget. */
export function BudgetBar({
	usage,
	className,
}: {
	usage: BudgetLike;
	className?: string;
}) {
	const pct = budgetPercent(usage);
	return (
		<div
			// The figures beside the bar say the same in words.
			aria-hidden
			className={cn("h-[3px] overflow-hidden rounded-full bg-line2", className)}
		>
			<span
				className={cn(
					"rail-fill block h-full rounded-full",
					FILL[budgetTone(usage)],
				)}
				style={{ width: `${pct}%` }}
			/>
		</div>
	);
}

const VERDICT = {
	over: { word: "Over", tone: "negative", fill: "bad" },
	behind: { word: "Behind", tone: "negative", fill: "bad" },
	fast: { word: "Fast", tone: "warning", fill: "warn" },
	"on-pace": { word: "On pace", tone: "positive", fill: "ok" },
} as const satisfies Record<
	BudgetVerdict,
	{ word: string; tone: "negative" | "warning" | "positive"; fill: BudgetTone }
>;

const TONE_RANK = { ok: 0, warn: 1, bad: 2 } as const satisfies Record<
	BudgetTone,
	number
>;

/** One row of the Projects list: a bullet bar (the band is where the hours
 *  should be by today, the fill is the hours used), the verdict and
 *  "31,00 / 184,00". Empty for a project with no hours budget. */
export function BudgetCell({
	usage,
	gap,
}: {
	usage: BudgetLike | undefined;
	/** The share gap this month: null for none, undefined while it loads. */
	gap: { people: number; own: boolean } | null | undefined;
}) {
	if (!usage) return null;
	const raw = budgetVerdict(usage, gap != null);
	// Until the gaps load, only "over" is sure: the rest could be "behind".
	const verdict = gap === undefined && raw !== "over" ? null : raw;
	const tone = budgetTone(usage);
	const fill =
		verdict && TONE_RANK[VERDICT[verdict].fill] > TONE_RANK[tone]
			? VERDICT[verdict].fill
			: tone;
	return (
		<div className="flex items-center gap-3">
			<div
				// The verdict and the figures beside the bar say the same in words.
				aria-hidden
				className="relative h-1.5 w-36 shrink-0 overflow-hidden rounded-full bg-line2"
			>
				{usage.pace && (
					<span
						className="absolute inset-y-0 left-0 bg-foreground/14"
						style={{ width: `${usage.pace.timePct}%` }}
					/>
				)}
				<span
					className={cn(
						"rail-fill absolute inset-y-px left-0 rounded-full",
						FILL[fill],
					)}
					style={{ width: `${budgetPercent(usage)}%` }}
				/>
			</div>
			<span className="min-w-16 shrink-0">
				{verdict && <VerdictPill verdict={verdict} usage={usage} gap={gap} />}
			</span>
			<span className="mono whitespace-nowrap">
				{budgetHours(usage.usedSeconds)}
				<span className="text-muted-foreground">
					{" "}
					/ {budgetHours(usage.budgetSeconds)}
				</span>
			</span>
		</div>
	);
}

function VerdictPill({
	verdict,
	usage,
	gap,
}: {
	verdict: BudgetVerdict;
	usage: BudgetLike;
	gap: { people: number; own: boolean } | null | undefined;
}) {
	const { word, tone } = VERDICT[verdict];
	const line = budgetVerdictLine(
		verdict,
		usage,
		gap?.own ? "you" : (gap?.people ?? 0),
	);
	return (
		<Tooltip>
			<TooltipTrigger render={<span />}>
				<StatusPill tone={tone}>{word}</StatusPill>
				<span className="sr-only">: {line}</span>
			</TooltipTrigger>
			<TooltipContent>{line}</TooltipContent>
		</Tooltip>
	);
}

/** The budget band of one project on its page. `moneyUsed` is set for a PM or
 *  an admin only. */
export function BudgetCard({
	usage,
	moneyUsed,
	series,
}: {
	usage: BudgetLike;
	moneyUsed?: string | null;
	/** The hours for each period. Without it the tiles draw plain bars. */
	series?: BudgetSeriesLike | null;
}) {
	const tone = budgetTone(usage);
	const over = usage.remainingSeconds < 0;
	const { pace } = usage;
	const cells = 1 + (pace ? 1 : 0) + (moneyUsed != null ? 1 : 0);
	return (
		// The stats band below draws the line between the two bands.
		<StatTiles columns={cells === 3 ? 3 : 2} className="border-b-0">
			<StatTile
				label={`Budget · ${budgetWindowLabel(usage)}`}
				aside={
					<span
						className={cn(
							"inline-flex items-center gap-1.5 text-xs",
							TEXT[tone],
						)}
					>
						<span
							aria-hidden
							className={cn("size-1.5 rounded-full", FILL[tone])}
						/>
						{TONE_WORD[tone]}
					</span>
				}
				value={
					<>
						{budgetHours(usage.usedSeconds)}
						<Of>/ {budgetHours(usage.budgetSeconds)}</Of>
					</>
				}
				caption={
					series
						? forecastCaption(usage, series)
						: over
							? `${budgetHours(-usage.remainingSeconds)} h over`
							: `${budgetHours(usage.remainingSeconds)} h left`
				}
				percent={budgetPercent(usage)}
				tone={tone}
				graph={
					series && <BurnUpGraph usage={usage} series={series} tone={tone} />
				}
				className={cells === 1 ? "@xl/page:col-span-2" : undefined}
			/>
			{pace && (
				<StatTile
					label="Pace"
					value={
						<>
							{pace.usedPct}%<Of>of the hours</Of>
						</>
					}
					caption={
						series
							? `${pace.timePct}% of the time has passed · bars are hours per ${series.unit}`
							: `${pace.timePct}% of the time has passed`
					}
					percent={pace.timePct}
					graph={series && <RateGraph usage={usage} series={series} />}
				/>
			)}
			{moneyUsed != null && (
				<StatTile
					label="Budget used"
					value={budgetMoney(moneyUsed)}
					caption="the amount, in proportion to the hours"
				/>
			)}
		</StatTiles>
	);
}

/** The quiet line under the project picker in the entry form. It reads one
 *  cached query and shows nothing for a project with no budget. */
export function BudgetLine({ projectId }: { projectId: string | null }) {
	const orgSlug = useOrgSlug();
	const { data } = useQuery({
		...projectBudgetQuery(orgSlug, projectId ?? ""),
		enabled: projectId != null && projectId !== "",
	});
	// A budget for each person shows the person's own line (`ShareLine`), not
	// what the whole team has left.
	const { data: shares } = useQuery({
		...projectShareLinesQuery(orgSlug, projectId ?? ""),
		enabled: projectId != null && projectId !== "",
	});
	if (!data || shares !== null) return null;
	return (
		<p className={cn("text-xs", TEXT[budgetTone(data)])}>
			{budgetLeftLine(data)}
		</p>
	);
}
