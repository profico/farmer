/**
 * `GET …/home` — the week chart of the home page, for the caller.
 *
 * The web app computes the marks in the browser with `lib/day-marks.ts`. A
 * client that cannot import `@farmer/core` gets them from the server, so the
 * two cannot disagree. The figures of the week and the month are on
 * `GET …/tracking`, and the entries are on `GET …/time-entries`.
 */

/** How a working day stands. `covered` is a short day that the rest of the
 *  week made up for. */
export type ApiDayMark = "done" | "covered" | "short";

export type ApiHomeDay = {
	date: string;
	/** Everything logged on the day: work, breaks and time off. */
	seconds: number;
	/** The name of the public holiday on the day, or null. */
	holiday: string | null;
	/** Null for a day that is not judged: a weekend, a holiday or a day after
	 *  today. */
	mark: ApiDayMark | null;
};

/** What waits for the caller. A client skips a kind it does not know. */
export type ApiTodoItem = {
	id: string;
	/** `short-day`: a past working day with too little time. `share-gap`: less
	 *  time than the caller's share of a project. `team-gap`: people under
	 *  their share on a project the caller manages. `budget`: such a project
	 *  used 80% or more of its hours. */
	kind: "short-day" | "share-gap" | "team-gap" | "budget";
	/** `high`: a full working day or more is missing, a day is empty, or a
	 *  budget is over. `medium`: 2 hours or more, or a budget from 90%. */
	priority: "high" | "medium" | "low";
	/** The day of a `short-day`, else null. */
	date: string | null;
	project: {
		id: string;
		name: string;
		code: string | null;
		icon: string | null;
	} | null;
	/** The missing time. For a `budget`, the time left, negative when over. */
	seconds: number;
	/** The people who are short, for a `team-gap`. */
	people: number | null;
	/** How much of the budget is used, for a `budget`. */
	usedPct: number | null;
};

export type ApiHome = {
	/** Today, in the organization's timezone. */
	today: string;
	/** The first and the last day of this week, by the organization's
	 *  `weekStartsOn`. */
	from: string;
	to: string;
	/** What one working day is worth for the caller this month. */
	daySeconds: number;
	/** The seven days, in the order of the organization's week. */
	days: ApiHomeDay[];
	/** What the caller must do next, the highest priority first. */
	todo: ApiTodoItem[];
};
