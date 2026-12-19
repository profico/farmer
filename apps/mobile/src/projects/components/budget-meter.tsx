import type { BudgetUsage } from "@farmer/api-client";
import { View } from "react-native";

import { useProjectBudget } from "../../api/projects";
import { Text } from "../../ui/components";
import { ProgressBar } from "../../ui/progress";
import { usePalette } from "../../ui/theme";
import { SPACE } from "../../ui/type";
import {
	budgetHours,
	budgetLeftLine,
	budgetShare,
	budgetTone,
	budgetWindowLabel,
} from "../budget";

const useToneColor = (usage: BudgetUsage) => {
	const palette = usePalette();
	const tone = budgetTone(usage);
	if (tone === "bad") return palette.error;
	return tone === "warn" ? palette.warning : palette.onSurfaceVariant;
};

/** The quiet line under the project picker in the entry form. It reads one
 *  cached query and shows nothing for a project with no budget. */
export function BudgetLeftLine({ projectId }: { projectId: string | null }) {
	const budget = useProjectBudget(projectId);
	const usage = budget.data ?? null;
	if (!usage) return null;
	return <LeftLine usage={usage} />;
}

function LeftLine({ usage }: { usage: BudgetUsage }) {
	const color = useToneColor(usage);
	return (
		<Text variant="bodySmall" color={color}>
			{budgetLeftLine(usage)}
		</Text>
	);
}

const money = (decimal: string) =>
	Number(decimal).toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	});

/** The budget of one project on its page: the hours used and left, a bar, the
 *  window, the pace and, for a PM, the money. Nothing for a project with no
 *  hours budget. */
export function BudgetCard({ projectId }: { projectId: string }) {
	const palette = usePalette();
	const budget = useProjectBudget(projectId);
	const usage = budget.data ?? null;
	if (!usage) return null;
	return (
		<View style={{ gap: SPACE.s }}>
			<Text variant="titleMedium">
				{`${budgetHours(usage.usedSeconds)} of ${budgetHours(usage.budgetSeconds)} h used`}
			</Text>
			<ProgressBar value={budgetShare(usage)} />
			<LeftLine usage={usage} />
			<Text variant="bodySmall" color={palette.onSurfaceVariant}>
				{budgetWindowLabel(usage)}
			</Text>
			{usage.paceUsedPct !== null && usage.paceTimePct !== null ? (
				<Text variant="bodySmall" color={palette.onSurfaceVariant}>
					{`${usage.paceUsedPct}% of hours, ${usage.paceTimePct}% of time`}
				</Text>
			) : null}
			{usage.moneyUsed !== null ? (
				<Text variant="bodySmall" color={palette.onSurfaceVariant}>
					{`Budget used: ${money(usage.moneyUsed)}`}
				</Text>
			) : null}
		</View>
	);
}
