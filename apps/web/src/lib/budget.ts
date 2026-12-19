import { formatReportHours } from "@farmer/core/lib/report-format";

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
};

const compactHours = (seconds: number): string => {
	const hours = seconds / 3600;
	return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
};

/** Agreed hours minus tracked hours. Negative when over. Null with no agreed
 *  hours. */
export const shareLeftSeconds = (line: ShareLineLike): number | null =>
	line.agreedSeconds == null ? null : line.agreedSeconds - line.trackedSeconds;

/** "61 of 84 h this month". Null when the agreed hours are unknown. */
export const shareLine = (line: ShareLineLike | undefined): string | null =>
	line?.agreedSeconds == null
		? null
		: `${compactHours(line.trackedSeconds)} of ${compactHours(line.agreedSeconds)} h this month`;

/** The quiet line under the project picker. Never blocks saving. */
export const budgetLeftLine = (u: BudgetLike): string => {
	if (u.remainingSeconds < 0) {
		return `${budgetHours(-u.remainingSeconds)} h over budget`;
	}
	const left = `${budgetHours(u.remainingSeconds)} h left`;
	if (u.cadence === "total") return `All time: ${left}`;
	return `${left} this ${u.cadence === "monthly" ? "month" : "year"}`;
};
