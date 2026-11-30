import { expect, test } from "bun:test";

import { present } from "../test/harness";
import { groupNotices, noticeText } from "./absence-sync-notice";

const names = new Map([
	["t-vac", "Vacation"],
	["t-sick", "Sick leave"],
]);
const nameOf = (id: string) => names.get(id) ?? "time off";

test("counts days by person and task, and words the notice", () => {
	const notices = groupNotices({
		added: [
			{ userId: "u1", taskId: "t-vac" },
			{ userId: "u1", taskId: "t-vac" },
			{ userId: "u1", taskId: "t-sick" },
			{ userId: "u2", taskId: "t-vac" },
		],
		removed: [{ userId: "u1", taskId: "t-vac" }],
		replaced: [{ userId: "u1" }],
	});
	expect([...notices.keys()]).toEqual(["u1", "u2"]);
	expect(noticeText(present(notices.get("u1"), "notice"), nameOf)).toBe(
		"absence.io added 2 days of Vacation and 1 day of Sick leave. absence.io removed 1 day of Vacation. absence.io replaced 1 day booked in Farmer.",
	);
	expect(noticeText(present(notices.get("u2"), "notice"), nameOf)).toBe(
		"absence.io added 1 day of Vacation.",
	);
});

test("no change gives no notice", () => {
	expect(groupNotices({ added: [], removed: [], replaced: [] }).size).toBe(0);
});
