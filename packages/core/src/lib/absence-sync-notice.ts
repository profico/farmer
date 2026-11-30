// What a pass tells a person: the days absence.io added or removed, counted
// by task. Pure, so the wording is tested without a database.

export type DayChange = { userId: string; taskId: string };

export type PersonNotice = {
	added: Map<string, number>;
	removed: Map<string, number>;
	/** Days a person booked in Farmer that absence.io replaced. */
	replaced: number;
};

const bump = (counts: Map<string, number>, taskId: string) =>
	counts.set(taskId, (counts.get(taskId) ?? 0) + 1);

/** The changed days of each person. A person with none is absent. */
export const groupNotices = (changes: {
	added: DayChange[];
	removed: DayChange[];
	replaced: { userId: string }[];
}): Map<string, PersonNotice> => {
	const byPerson = new Map<string, PersonNotice>();
	const noticeOf = (userId: string) => {
		let notice = byPerson.get(userId);
		if (!notice) {
			notice = { added: new Map(), removed: new Map(), replaced: 0 };
			byPerson.set(userId, notice);
		}
		return notice;
	};
	for (const row of changes.added) bump(noticeOf(row.userId).added, row.taskId);
	for (const row of changes.removed)
		bump(noticeOf(row.userId).removed, row.taskId);
	for (const row of changes.replaced) noticeOf(row.userId).replaced += 1;
	return byPerson;
};

const dayCount = (count: number, name: string) =>
	`${String(count)} ${count === 1 ? "day" : "days"} of ${name}`;

const sentence = (
	verb: string,
	counts: Map<string, number>,
	nameOf: (taskId: string) => string,
) =>
	counts.size === 0
		? null
		: `absence.io ${verb} ${[...counts]
				.map(([taskId, count]) => dayCount(count, nameOf(taskId)))
				.join(" and ")}.`;

/** One short text, for example "absence.io added 3 days of Vacation." */
export const noticeText = (
	notice: PersonNotice,
	nameOf: (taskId: string) => string,
): string =>
	[
		sentence("added", notice.added, nameOf),
		sentence("removed", notice.removed, nameOf),
		notice.replaced > 0
			? `absence.io replaced ${String(notice.replaced)} ${notice.replaced === 1 ? "day" : "days"} booked in Farmer.`
			: null,
	]
		.filter((part): part is string => part !== null)
		.join(" ");
