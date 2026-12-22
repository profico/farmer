import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { dayTitle } from "../../lib/days";
import { ProjectMark } from "../../projects/components/project-mark";
import { ActionButton, Card, ListRow, Text } from "../../ui/components";
import { Icon } from "../../ui/icon";
import { usePalette } from "../../ui/theme";
import { SPACE } from "../../ui/type";
import { type TodoItem, type TodoRow, todoRow } from "../todo";

const SHOWN = 3;

const PRIORITY = {
	high: { label: "High priority", color: "error" },
	medium: { label: "Medium priority", color: "tertiary" },
	low: { label: "Low priority", color: "onSurfaceVariant" },
} as const;

/** What waits for the person, the highest priority first, or nothing. A row leaves the list when the work
 *  is done. */
export function TodoCard({
	items,
	today,
	onOpenDay,
}: {
	/** Absent while it loads, and on an older server. */
	items: readonly TodoItem[] | undefined;
	today: string;
	onOpenDay: (day: string) => void;
}) {
	const palette = usePalette();
	const router = useRouter();
	const [expanded, setExpanded] = useState(false);
	const rows = (items ?? []).flatMap((item) => {
		const row = todoRow(item, (date) =>
			dayTitle(date, today).replace("Yesterday", "yesterday"),
		);
		return row ? [row] : [];
	});
	if (rows.length === 0) return null;
	const open = ({ target }: TodoRow) => {
		if (target.to === "day") {
			onOpenDay(target.date);
			return;
		}
		router.push({
			pathname: target.to === "team" ? "/projects/[id]/team" : "/projects/[id]",
			params: { id: target.projectId },
		});
	};
	return (
		<Card style={{ padding: 0, gap: 0, overflow: "hidden" }}>
			<View
				style={{
					flexDirection: "row",
					alignItems: "center",
					justifyContent: "space-between",
					minHeight: 48,
					paddingHorizontal: SPACE.l,
				}}
			>
				<Text variant="titleSmall">To do</Text>
				{rows.length > SHOWN ? (
					<ActionButton
						label={expanded ? "Show less" : `Show all ${rows.length}`}
						variant="text"
						onPress={() => setExpanded((value) => !value)}
					/>
				) : null}
			</View>
			{(expanded ? rows : rows.slice(0, SHOWN)).map((row) => (
				<ListRow
					key={row.id}
					leading={
						row.project ? (
							<ProjectMark icon={row.project.icon} name={row.project.name} />
						) : (
							<View style={{ width: 36, alignItems: "center" }}>
								<Icon name="calendar" color={palette.onSurfaceVariant} />
							</View>
						)
					}
					title={row.title}
					subtitle={row.subtitle}
					trailing={
						<Text
							variant="labelLarge"
							color={palette[PRIORITY[row.priority].color]}
						>
							{row.figure}
						</Text>
					}
					accessibilityLabel={[
						row.title,
						row.subtitle,
						row.figure,
						PRIORITY[row.priority].label,
					]
						.filter(Boolean)
						.join(", ")}
					onPress={() => open(row)}
				/>
			))}
		</Card>
	);
}
