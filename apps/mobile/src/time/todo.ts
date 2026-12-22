import type { Home } from "@farmer/api-client";

import { formatHours } from "../lib/duration";

export type TodoItem = NonNullable<Home["todo"]>[number];

export type TodoRow = {
	id: string;
	title: string;
	subtitle?: string;
	/** "5h short", at the end of the row. */
	figure: string;
	priority: "high" | "medium" | "low";
	project: TodoItem["project"];
	/** Where a press goes. */
	target:
		| { to: "day"; date: string }
		| { to: "project" | "team"; projectId: string };
};

/** A level of a newer server reads as low. */
const priorityOf = ({ priority }: TodoItem): TodoRow["priority"] =>
	priority === "high" || priority === "medium" ? priority : "low";

/** One item as the row shows it. Null for a kind that this version of the app
 *  does not know, from a newer server. */
export const todoRow = (
	item: TodoItem,
	dayLabel: (date: string) => string,
): TodoRow | null => {
	const { id, project } = item;
	const priority = priorityOf(item);
	const missing = `${formatHours(item.seconds)} short`;
	if (item.kind === "short-day" && item.date) {
		return {
			id,
			title: `Track time for ${dayLabel(item.date)}`,
			figure: missing,
			priority,
			project: null,
			target: { to: "day", date: item.date },
		};
	}
	if (!project) return null;
	switch (item.kind) {
		case "share-gap":
			return {
				id,
				title: `Track your share of ${project.name}`,
				figure: missing,
				priority,
				project,
				target: { to: "project", projectId: project.id },
			};
		case "team-gap":
			return {
				id,
				title: project.name,
				subtitle: `${item.people ?? 0} ${item.people === 1 ? "person" : "people"} under their share`,
				figure: missing,
				priority,
				project,
				target: { to: "team", projectId: project.id },
			};
		case "budget": {
			const over = item.seconds < 0;
			return {
				id,
				title: project.name,
				subtitle: `${item.usedPct ?? 0}% of the budget used`,
				figure: `${formatHours(Math.abs(item.seconds))} ${over ? "over" : "left"}`,
				priority,
				project,
				target: { to: "project", projectId: project.id },
			};
		}
		default:
			return null;
	}
};
