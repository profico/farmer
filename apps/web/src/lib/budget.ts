import { formatReportHours } from "@farmer/core/lib/report-format";
import { shareGapSeconds } from "@farmer/core/lib/share-gap";

import { formatMonthKey } from "#/lib/format-date.ts";

/** The part of a budget meter the helpers below read. */
export type BudgetLike = {
	cadence: "total" | "monthly" | "yearly";
	budgetSeconds: number;
	usedSeconds: number;
	remainingSeconds: number;
	window: { from: string; to: string };
	pace?: { usedPct: number; timePct: number } | null;
};

export type BudgetTone = "ok" | "warn" | "bad";

/** Under this share of the budget left, the meter warns. */
const WARN_LEFT_SHARE = 0.2;

/** The same figure the reports and the project page show: "412,00". */
export const budgetHours = formatReportHours;

const MONEY = new Intl.NumberFormat("hr-HR", {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

/** A decimal string from the server, in the app's number format. */
export const budgetMoney = (decimal: string): string =>
	MONEY.format(Number(decimal));

export const budgetTone = (u: BudgetLike): BudgetTone => {
	if (u.remainingSeconds < 0) return "bad";
	return u.remainingSeconds < u.budgetSeconds * WARN_LEFT_SHARE ? "warn" : "ok";
};

export type BudgetVerdict = "over" | "behind" | "fast" | "on-pace";

/** Points of the budget used ahead of the time passed before "fast". */
const FAST_MARGIN_PCT = 10;

/** The state of a budget in one word. `behind`: someone on the project
 *  tracked less than their share. Null: no pace and not over. Hours used
 *  behind the time read "on-pace": under-use is not a risk to the budget. */
export const budgetVerdict = (
	u: BudgetLike,
	hasShareGap: boolean,
): BudgetVerdict | null => {
	if (u.remainingSeconds < 0) return "over";
	if (hasShareGap) return "behind";
	if (!u.pace) return null;
	return u.pace.usedPct > u.pace.timePct + FAST_MARGIN_PCT ? "fast" : "on-pace";
};

const behindLine = (peopleShort: number | "you"): string => {
	if (peopleShort === "you") return "You tracked less than your share so far";
	const who = peopleShort === 1 ? "1 person" : `${peopleShort} people`;
	return `${who} tracked less than their share so far`;
};

/** What a verdict means for this budget, for the badge's tooltip.
 *  `peopleShort`: the people with a share gap, for `behind`; "you" when the
 *  caller sees only their own line. */
export const budgetVerdictLine = (
	verdict: BudgetVerdict,
	u: BudgetLike,
	peopleShort: number | "you",
): string => {
	if (verdict === "over") {
		return `${budgetHours(-u.remainingSeconds)} h over the budget`;
	}
	if (verdict === "behind") return behindLine(peopleShort);
	const used = `${u.pace?.usedPct ?? 0}% of the hours used`;
	const time = `${u.pace?.timePct ?? 0}% of the time passed`;
	return verdict === "fast" ? `${used}, only ${time}` : `${used}, ${time}`;
};

/** Share of the budget used, 0 to 100, for a bar. */
export const budgetPercent = (u: BudgetLike): number =>
	Math.min(100, Math.round((u.usedSeconds / u.budgetSeconds) * 100));

const dayLabel = (key: string): string => {
	const [y, m, d] = key.split("-").map(Number);
	return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		year: "numeric",
	});
};

/** "December 2026", "Since 3 Mar 2026" or "All time". */
export const budgetWindowLabel = (u: BudgetLike): string => {
	if (u.cadence === "total") return "All time";
	if (u.cadence === "monthly") return formatMonthKey(u.window.from.slice(0, 7));
	return `Since ${dayLabel(u.window.from)}`;
};

/** The figures of one person's line for a month. */
export type ShareLineLike = {
	sharePct: number | null;
	flexible: boolean;
	agreedSeconds: number | null;
	trackedSeconds: number;
	agreedSoFarSeconds: number | null;
	trackedSoFarSeconds: number;
};

/** "15 h not tracked so far", from a quarter hour up. Null otherwise. */
export const shareGapLine = (
	line: ShareLineLike | undefined,
): string | null => {
	const gap = line ? shareGapSeconds(line) : null;
	return gap == null ? null : `${budgetHours(gap)} h not tracked so far`;
};

/** "61 of 84 h this month" (or "in November"). Null when the agreed hours are unknown. */
export const shareLine = (
	line: ShareLineLike | undefined,
	when = "this month",
): string | null =>
	line?.agreedSeconds == null
		? null
		: `${budgetHours(line.trackedSeconds)} of ${budgetHours(line.agreedSeconds)} h ${when}`;

/** "this month" for the current month, else "in November" ("in November 2025" in another year). `entryDay` is yyyy-MM-dd. */
export const shareWhen = (entryDay: string, today: string): string => {
	if (entryDay.slice(0, 7) === today.slice(0, 7)) return "this month";
	const name = formatMonthKey(entryDay.slice(0, 7));
	const sameYear = entryDay.slice(0, 4) === today.slice(0, 4);
	return `in ${sameYear ? name.split(" ")[0] : name}`;
};

/** The quiet line under the project picker. Never blocks saving. */
export const budgetLeftLine = (u: BudgetLike): string => {
	if (u.remainingSeconds < 0) {
		return `${budgetHours(-u.remainingSeconds)} h over budget`;
	}
	const left = `${budgetHours(u.remainingSeconds)} h left`;
	if (u.cadence === "total") return `All time: ${left}`;
	return `${left} this ${u.cadence === "monthly" ? "month" : "year"}`;
};
