import { foldForSearch, matchesSearch } from "@farmer/core/lib/search";

export type CommandGroup =
	| "Actions"
	| "Projects"
	| "Project pages"
	| "Tasks"
	| "Clients"
	| "People"
	| "Pages"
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
	/** Left out while the query is empty. */
	queryOnly?: boolean;
};

const GROUP_ORDER: CommandGroup[] = [
	"Actions",
	"Projects",
	"Project pages",
	"Tasks",
	"Clients",
	"People",
	"Pages",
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

export type Arranged<T> = {
	shown: T[];
	/** How many entries each capped group still holds back. */
	hidden: Partial<Record<CommandGroup, number>>;
};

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
					!(empty && entry.queryOnly) &&
					matchesSearch(query, [...entry.fields, ...(entry.keywords ?? [])]),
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
