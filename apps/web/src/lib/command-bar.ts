import { matchesSearch } from "@farmer/core/lib/search";

export type CommandGroup = "Projects" | "Clients" | "People" | "Pages";

export type CommandEntry = {
	id: string;
	group: CommandGroup;
	/** The text the query is matched against: name, code, client. */
	fields: readonly (string | null | undefined)[];
};

const GROUP_ORDER: CommandGroup[] = ["Projects", "Clients", "People", "Pages"];
// With no query, the pages come first and only a few projects follow.
const EMPTY_ORDER: CommandGroup[] = ["Pages", "Projects"];
const PER_GROUP = 6;
const EMPTY_PROJECTS = 4;

/** The entries to show for a query, in group order. */
export function arrangeEntries<T extends CommandEntry>(
	entries: readonly T[],
	query: string,
): T[] {
	const empty = query.trim() === "";
	const order = empty ? EMPTY_ORDER : GROUP_ORDER;
	return order.flatMap((group) => {
		const rows = entries.filter(
			(entry) => entry.group === group && matchesSearch(query, entry.fields),
		);
		if (!empty) return rows.slice(0, PER_GROUP);
		return group === "Projects" ? rows.slice(0, EMPTY_PROJECTS) : rows;
	});
}
