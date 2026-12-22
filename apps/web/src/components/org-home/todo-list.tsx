import { formatReportHours } from "@farmer/core/lib/report-format";
import type { TodoItem, TodoPriority } from "@farmer/core/services";
import {
	CalendarBlankIcon,
	CaretDownIcon,
	CaretUpIcon,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useState } from "react";

import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { StatusPill } from "#/components/status-pill.tsx";
import { GhostRow } from "#/components/ui/ghost-row.tsx";
import { formatDateKeyShort } from "#/lib/format-date.ts";
import { dateSearch } from "#/lib/time-search.ts";
import { cn } from "#/lib/utils.ts";

const SHOWN = 3;

// The bleed of the entry rows below: text on the column's edge, fill and rules
// to the island's edge.
const ROW =
	"group/todo flex items-center gap-3 px-(--island-px) py-2.5 transition-colors duration-(--dur-fast) hover:bg-muted";

const PRIORITY = {
	high: { pill: { label: "High", tone: "negative" }, figure: "text-bad" },
	medium: { pill: { label: "Medium", tone: "warning" }, figure: "text-warn" },
	low: { pill: null, figure: "text-muted-foreground" },
} as const;

/** What waits for the person, the highest priority first, or nothing. Each
 *  row opens the screen where the work is done, and leaves when it is. */
export function TodoList({
	items,
	orgSlug,
	today,
}: {
	items: readonly TodoItem[];
	orgSlug: string;
	today: string;
}) {
	const [expanded, setExpanded] = useState(false);
	if (items.length === 0) return null;
	const shown = expanded ? items : items.slice(0, SHOWN);
	return (
		<section aria-labelledby="todo-title" className="@container/todo mb-7">
			<div className="section-head">
				<h2 id="todo-title" className="eyebrow">
					To do
				</h2>
				<span className="text-sm text-muted-foreground">
					{items.length} {items.length === 1 ? "item" : "items"}
				</span>
			</div>
			<ul className="-mx-(--island-px) mt-3 divide-y divide-line2 border-b border-line2">
				{shown.map((item) => (
					<li key={item.id}>
						<TodoRow item={item} orgSlug={orgSlug} today={today} />
					</li>
				))}
			</ul>
			{items.length > SHOWN && (
				<GhostRow
					icon={expanded ? <CaretUpIcon /> : <CaretDownIcon />}
					onClick={() => setExpanded((open) => !open)}
				>
					{expanded ? "Show less" : `Show ${items.length - SHOWN} more`}
				</GhostRow>
			)}
		</section>
	);
}

function TodoRow({
	item,
	orgSlug,
	today,
}: {
	item: TodoItem;
	orgSlug: string;
	today: string;
}) {
	const { project } = item;
	if (item.kind === "short-day" && item.date) {
		return (
			<Link
				to="/$orgSlug/time"
				params={{ orgSlug }}
				search={dateSearch(item.date, today)}
				className={ROW}
			>
				<RowBody
					priority={item.priority}
					mark={
						<span className="grid size-7 shrink-0 place-items-center rounded-md border border-line2 bg-secondary text-muted-foreground">
							<CalendarBlankIcon className="size-4" />
						</span>
					}
					title={formatDateKeyShort(item.date)}
					seconds={item.seconds}
					unit="short"
					action="Track time"
				/>
			</Link>
		);
	}
	if (!project) return null;
	const named = {
		priority: item.priority,
		mark: <ProjectIcon icon={project.icon} name={project.name} size="sm" />,
		title: project.name,
	};
	if (item.kind === "share-gap") {
		return (
			<Link to="/$orgSlug/time/month" params={{ orgSlug }} className={ROW}>
				<RowBody
					{...named}
					detail="Under your share"
					seconds={item.seconds}
					unit="short"
					action="Track time"
				/>
			</Link>
		);
	}
	const params = { orgSlug, projectId: project.id };
	if (item.kind === "team-gap") {
		return (
			<Link
				to="/$orgSlug/projects/$projectId/team"
				params={params}
				className={ROW}
			>
				<RowBody
					{...named}
					detail={`${item.people} ${item.people === 1 ? "person" : "people"} under their share`}
					seconds={item.seconds}
					unit="short"
					action="Open team"
				/>
			</Link>
		);
	}
	const over = item.seconds < 0;
	return (
		<Link to="/$orgSlug/projects/$projectId" params={params} className={ROW}>
			<RowBody
				{...named}
				detail={`${item.usedPct}% of the budget used`}
				seconds={Math.abs(item.seconds)}
				unit={over ? "over" : "left"}
				action="Open project"
			/>
		</Link>
	);
}

function RowBody({
	priority,
	mark,
	title,
	detail,
	seconds,
	unit,
	action,
}: {
	priority: TodoPriority;
	mark: ReactNode;
	title: string;
	detail?: string;
	seconds: number;
	unit: string;
	action: string;
}) {
	const { pill, figure } = PRIORITY[priority];
	return (
		<>
			{mark}
			<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
				<span className="min-w-0 truncate text-base font-medium">{title}</span>
				{detail && (
					<span className="text-sm text-muted-foreground">{detail}</span>
				)}
			</span>
			{pill && (
				<StatusPill tone={pill.tone}>
					{pill.label} <span className="sr-only">priority</span>
				</StatusPill>
			)}
			<span className="shrink-0 text-right text-sm text-muted-foreground @md/todo:w-24">
				<span className={cn("mono", figure)}>{formatReportHours(seconds)}</span>{" "}
				{unit}
			</span>
			<span className="hidden w-24 shrink-0 text-right text-sm text-faint transition-colors duration-(--dur-fast) group-hover/todo:text-foreground @md/todo:block">
				{action}
			</span>
		</>
	);
}
