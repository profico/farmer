import { type DayMark, weekDayMarks } from "@farmer/core/lib/day-marks";
import { addDaysToKey, type WeekStartsOn } from "@farmer/core/lib/time";

import { orderedWeekdays } from "#/lib/weekdays.ts";

export type WeekDay = {
	label: string;
	key: string;
	seconds: number;
	isToday: boolean;
	isWeekend: boolean;
	holiday: string | undefined;
	mark: DayMark | undefined;
};

export type DayVerdict = "none" | "ok" | "covered" | "bad" | "warn";

/** A covered day is grey, not amber: the week has made up for it, and a bar
 *  still in the week's colors would be the alarm the timesheet strip no
 *  longer raises. A holiday is "warn" and is drawn on its own. */
export function dayVerdict(d: WeekDay): DayVerdict {
	if (d.holiday) return "warn";
	if (d.mark == null) return "none";
	if (d.mark === "done") return "ok";
	if (d.mark === "covered") return "covered";
	return d.seconds === 0 ? "bad" : "warn";
}

export function greetingForHour(hour: number): string {
	if (hour < 12) return "Good morning";
	if (hour < 18) return "Good afternoon";
	return "Good evening";
}

type TimedEntry = { date: string; durationSeconds: number };

export function sumSeconds(entries: readonly TimedEntry[]): number {
	return entries.reduce((sum, e) => sum + e.durationSeconds, 0);
}

/** A pick outside the week on screen (the week moved on at midnight) is
 *  dropped. Null means today. */
export function resolveSelectedDay(
	pickedDay: string | null,
	weekStart: string,
	weekEnd: string,
	today: string,
): string {
	return pickedDay && pickedDay >= weekStart && pickedDay <= weekEnd
		? pickedDay
		: today;
}

export type WeekChartData = { perDay: WeekDay[] };

/** Everything the week chart draws, from the week's entries. */
export function buildWeekChart({
	entries,
	weekStart,
	weekStartsOn,
	today,
	daySeconds,
	daySecondsByMonth,
	tolerancePct,
	firstDay,
	holidays,
}: {
	entries: readonly TimedEntry[];
	weekStart: string;
	weekStartsOn: WeekStartsOn;
	today: string;
	daySeconds: number;
	daySecondsByMonth?: ReadonlyMap<string, number | null>;
	tolerancePct?: number;
	firstDay?: string;
	holidays: ReadonlyMap<string, string>;
}): WeekChartData {
	const secondsByDay = new Map<string, number>();
	for (const entry of entries) {
		secondsByDay.set(
			entry.date,
			(secondsByDay.get(entry.date) ?? 0) + entry.durationSeconds,
		);
	}
	const weekDays = orderedWeekdays(weekStartsOn).map(
		({ day: weekday, label }, i) => ({
			weekday,
			label,
			key: addDaysToKey(weekStart, i),
		}),
	);
	// The same marks the timesheet's week strip draws, so a day the week has
	// made up for is never amber here and quiet there. A day with no mark is
	// not judged: a future day, a weekend and a public holiday are simply not
	// asked.
	const marks =
		daySeconds > 0
			? weekDayMarks({
					dates: weekDays.map((d) => d.key),
					secondsByDay,
					holidays,
					today,
					daySeconds,
					daySecondsByMonth,
					tolerancePct,
					firstDay,
				})
			: null;
	const perDay = weekDays.map(({ weekday, label, key }) => ({
		label,
		key,
		seconds: secondsByDay.get(key) ?? 0,
		isToday: key === today,
		isWeekend: weekday === 0 || weekday === 6,
		holiday: holidays.get(key),
		mark: marks?.get(key),
	}));
	return { perDay };
}

type AutoTrackedEntry = TimedEntry & {
	calendarEventId?: string | null;
	commitCount?: number | null;
	pullRequestCount?: number | null;
};

export type AutoTracked = {
	meetingCount: number;
	meetingSeconds: number;
	githubCount: number;
	githubSeconds: number;
	commitTotal: number;
	pullRequestTotal: number;
};

/** "Auto-tracked today": the blocks Farmer filled in for you rather than by
 *  hand — synced Google Calendar meetings (calendarEventId) and GitHub-linked
 *  work (commitCount, pullRequestCount). Both read straight off today's entries. */
export function summarizeAutoTracked(
	todayEntries: readonly AutoTrackedEntry[],
): AutoTracked {
	const meetingEntries = todayEntries.filter((e) => e.calendarEventId);
	const githubEntries = todayEntries.filter(
		(e) => (e.commitCount ?? 0) > 0 || (e.pullRequestCount ?? 0) > 0,
	);
	return {
		meetingCount: meetingEntries.length,
		meetingSeconds: sumSeconds(meetingEntries),
		githubCount: githubEntries.length,
		githubSeconds: sumSeconds(githubEntries),
		commitTotal: githubEntries.reduce((s, e) => s + (e.commitCount ?? 0), 0),
		pullRequestTotal: githubEntries.reduce(
			(s, e) => s + (e.pullRequestCount ?? 0),
			0,
		),
	};
}

/** The text of the GitHub line: "2 commits and 1 PR event". */
export function githubSummary(commitTotal: number, pullRequestTotal: number) {
	return [
		commitTotal > 0
			? `${commitTotal} commit${commitTotal === 1 ? "" : "s"}`
			: null,
		pullRequestTotal > 0
			? `${pullRequestTotal} PR event${pullRequestTotal === 1 ? "" : "s"}`
			: null,
	]
		.filter(Boolean)
		.join(" and ");
}

/** Series colors for projects, in rank order. `--chart-1` is the accent and
 *  `--chart-3` the warning tone, so they come last. */
const PROJECT_COLORS = [5, 2, 4, 1, 3].map((n) => `var(--chart-${n})`);

export const projectColor = (rank: number): string =>
	PROJECT_COLORS[rank % PROJECT_COLORS.length] ?? "var(--chart-5)";

type ProjectedEntry = {
	projectId?: string | null;
	durationSeconds: number;
	project?: { name: string; code: string | null } | null;
};

export type ProjectGroup = {
	projectId: string;
	/** The code when there is one, else the name. */
	label: string;
	seconds: number;
};

/** One day's entries by project, most time first. Time with no project
 *  (meetings, time off, breaks) is summed apart. */
export type ProjectGroups = {
	groups: ProjectGroup[];
	noProjectSeconds: number;
};

export function groupByProject(
	entries: readonly ProjectedEntry[],
): ProjectGroups {
	const byId = new Map<string, ProjectGroup>();
	let noProjectSeconds = 0;
	for (const e of entries) {
		if (!e.projectId || !e.project) {
			noProjectSeconds += e.durationSeconds;
			continue;
		}
		const group = byId.get(e.projectId) ?? {
			projectId: e.projectId,
			label: e.project.code || e.project.name,
			seconds: 0,
		};
		group.seconds += e.durationSeconds;
		byId.set(e.projectId, group);
	}
	return {
		groups: [...byId.values()].sort((a, b) => b.seconds - a.seconds),
		noProjectSeconds,
	};
}

export type PaceGeometry = {
	zeroY: number;
	points: { x: number; y: number }[];
};

/** The pace chart's drawing, in a 100 by `height` box: where each point and
 *  the zero line sit. Y runs from the lowest delta (or -1h) to the highest
 *  (or +2h), so a small wobble never fills the box. */
export function paceGeometry(
	deltas: readonly number[],
	height: number,
	pad = 3,
): PaceGeometry {
	const lo = Math.min(...deltas, -3600);
	const hi = Math.max(...deltas, 7200);
	const y = (v: number) => pad + ((hi - v) / (hi - lo)) * (height - 2 * pad);
	const last = deltas.length - 1;
	return {
		zeroY: y(0),
		// One point has no slope: it sits mid-width, on the zero line.
		points: deltas.map((d, i) =>
			last === 0 ? { x: 50, y: y(0) } : { x: 2 + (i / last) * 96, y: y(d) },
		),
	};
}
