import { foldForSearch, matchesSearch } from "@farmer/core/lib/search";

export type CommandGroup =
	| "Actions"
	| "Projects"
	| "Project pages"
	| "Tasks"
	| "Clients"
	| "People"
	| "Pages"
	| "Organizations"
	| "Conversations";

export type CommandEntry = {
	id: string;
	group: CommandGroup;
	/** The text the query is matched against: name, code, client. */
	fields: readonly (string | null | undefined)[];
	/** Words that find the entry but are not shown ("theme", "dark"). */
	keywords?: readonly string[];
	/** Ranked last in its group. */
	archived?: boolean;
	/** A project page: the project's own text. It shows only when the query
	 *  names the project and has a word beyond that ("acme team"), or when
	 *  the list is scoped to the project. */
	own?: readonly (string | null | undefined)[];
	/** The project whose pages a Tab on this row lists. */
	drill?: { id: string; name: string };
	/** The project a page row belongs to. */
	parentId?: string;
};

const GROUP_ORDER: CommandGroup[] = [
	"Actions",
	"Projects",
	"Project pages",
	"Tasks",
	"Clients",
	"People",
	"Pages",
	"Organizations",
	"Conversations",
];
// With no query, the pages come first and only a few projects follow.
const EMPTY_ORDER: CommandGroup[] = ["Pages", "Projects"];
export const PER_GROUP = 8;
const EMPTY_PROJECTS = 4;
const ARCHIVED_PENALTY = 10;

/** Lower is better: exact, prefix, word start, substring, then the rest. */
export function scoreEntry(query: string, entry: CommandEntry): number {
	const needle = foldForSearch(query);
	const texts = [...entry.fields, ...(entry.keywords ?? [])].map((text) =>
		foldForSearch(text ?? ""),
	);
	const best = Math.min(...texts.map((text) => scoreText(needle, text)), 4);
	return best + (entry.archived ? ARCHIVED_PENALTY : 0);
}

function scoreText(needle: string, text: string): number {
	if (needle === "" || text === "") return 4;
	if (text === needle) return 0;
	if (text.startsWith(needle)) return 1;
	if (text.includes(` ${needle}`)) return 2;
	return text.includes(needle) ? 3 : 4;
}

const terms = (text: string) =>
	foldForSearch(text).split(/\s+/).filter(Boolean);

function matchesSubPage(entry: CommandEntry, query: string): boolean {
	const own = foldForSearch((entry.own ?? []).join(" "));
	const named = terms(query).filter((term) => own.includes(term));
	const extra = terms(query).length - named.length;
	return named.length > 0 && extra > 0 && matchesSearch(query, entry.fields);
}

function isVisible(entry: CommandEntry, query: string): boolean {
	if (entry.own) return matchesSubPage(entry, query);
	return matchesSearch(query, [...entry.fields, ...(entry.keywords ?? [])]);
}

export type Arranged<T> = {
	shown: T[];
	/** How many entries each capped group still holds back. */
	hidden: Partial<Record<CommandGroup, number>>;
};

/** Where an arrow, Home or End key moves the active row, or null for any
 *  other key. Arrows wrap. */
export function moveIndex(
	key: string,
	current: number,
	length: number,
): number | null {
	if (length === 0) return null;
	const target = {
		ArrowDown: current + 1,
		ArrowUp: current - 1,
		Home: 0,
		End: length - 1,
	}[key];
	return target === undefined ? null : (target + length) % length;
}

/** What Tab, Shift+Tab and Backspace do: step into a project's pages, or
 *  back out of them. */
export function scopeStep(
	key: { key: string; shiftKey: boolean },
	state: { canDrill: boolean; scoped: boolean; query: string },
): "into" | "out" | null {
	if (key.key === "Tab" && !key.shiftKey && state.canDrill && !state.scoped)
		return "into";
	const back =
		(key.key === "Tab" && key.shiftKey) ||
		(key.key === "Backspace" && state.query === "");
	return state.scoped && back ? "out" : null;
}

/** The pages of one project, filtered by what follows the Tab. */
export function scopedEntries<T extends CommandEntry>(
	entries: readonly T[],
	projectId: string,
	query: string,
): T[] {
	return entries
		.filter(
			(entry) =>
				entry.parentId === projectId && matchesSearch(query, entry.fields),
		)
		.sort((a, b) => scoreEntry(query, a) - scoreEntry(query, b));
}

/** The entries to show for a query, ranked, in group order. A group in
 *  `expanded` shows all of its matches. */
export function arrangeEntries<T extends CommandEntry>(
	entries: readonly T[],
	query: string,
	expanded: ReadonlySet<string> = new Set(),
): Arranged<T> {
	const empty = query.trim() === "";
	const shown: T[] = [];
	const hidden: Arranged<T>["hidden"] = {};
	for (const group of empty ? EMPTY_ORDER : GROUP_ORDER) {
		const rows = entries
			.filter(
				(entry) =>
					entry.group === group &&
					!(empty && entry.own) &&
					isVisible(entry, query),
			)
			.map((entry) => ({ entry, score: scoreEntry(query, entry) }))
			.sort((a, b) => a.score - b.score)
			.map((row) => row.entry);
		const cap = empty && group === "Projects" ? EMPTY_PROJECTS : PER_GROUP;
		const take = expanded.has(group) ? rows.length : cap;
		shown.push(...rows.slice(0, take));
		if (rows.length > take) hidden[group] = rows.length - take;
	}
	return { shown, hidden };
}
