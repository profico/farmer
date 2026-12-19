import type { BudgetUsage } from "@farmer/api-client";

import { dayLabel, monthLabel } from "../reports/period";

export type BudgetTone = "ok" | "warn" | "bad";

/** Under this share of the budget left, the line warns. */
const WARN_LEFT_SHARE = 0.2;

/** "412" or "12.5": whole hours drop the decimal. */
export const budgetHours = (seconds: number) => {
	const tenths = Math.round(Math.abs(seconds) / 360);
	return tenths % 10 === 0 ? String(tenths / 10) : (tenths / 10).toFixed(1);
};

export const budgetTone = (usage: BudgetUsage): BudgetTone => {
	if (usage.remainingSeconds < 0) return "bad";
	return usage.remainingSeconds < usage.budgetSeconds * WARN_LEFT_SHARE
		? "warn"
		: "ok";
};

/** 0 to 1, for the bar. */
export const budgetShare = (usage: BudgetUsage) =>
	usage.budgetSeconds > 0
		? Math.min(1, usage.usedSeconds / usage.budgetSeconds)
		: 0;

/** "December 2026", "Since 3 Mar 2026" or "All time". */
export const budgetWindowLabel = (usage: BudgetUsage) => {
	if (usage.cadence === "monthly") return monthLabel(usage.windowFrom);
	if (usage.cadence === "yearly") return `Since ${dayLabel(usage.windowFrom)}`;
	return "All time";
};

/** The quiet line under the project picker. It never blocks saving. */
export const budgetLeftLine = (usage: BudgetUsage) => {
	if (usage.remainingSeconds < 0) {
		return `${budgetHours(usage.remainingSeconds)} h over budget`;
	}
	const left = `${budgetHours(usage.remainingSeconds)} h left`;
	if (usage.cadence === "monthly") return `${left} this month`;
	if (usage.cadence === "yearly") return `${left} this year`;
	return `All time: ${left}`;
};
