import {
	index,
	jsonb,
	pgEnum,
	pgTable,
	text,
	timestamp,
	unique,
	uuid,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth";
import { task } from "./domain";

const ts = (name: string) =>
	timestamp(name, { withTimezone: true, mode: "date" });
const org = () =>
	text("organization_id")
		.notNull()
		.references(() => organization.id, { onDelete: "cascade" });
const stamps = {
	createdAt: ts("created_at").notNull().defaultNow(),
	updatedAt: ts("updated_at").notNull().defaultNow(),
};

/** "redirect" sends people to absence.io; "allowed" keeps manual booking. */
export const absenceManualMode = pgEnum("absence_manual_mode", [
	"redirect",
	"allowed",
]);
export const absenceHolidaySource = pgEnum("absence_holiday_source", [
	"farmer",
	"absence_io",
]);

/** A reason as absence.io describes it, cached on the connection. */
export type AbsenceIoReasonInfo = {
	id: string;
	name: string;
	countsAsWork: boolean;
	isHourly: boolean;
};

export type AbsenceIoCounts = {
	added: number;
	changed: number;
	removed: number;
	replaced: number;
	heldBack: number;
	unmatched: number;
};

/** What the last pass left on the connection: its counts, and two flags that
 *  only a later pass clears. A failed read leaves both alone. */
export type AbsenceIoRunState = AbsenceIoCounts & {
	/** The mass-removal guard stopped a pass: it wanted to remove `removing` of
	 *  `of` synced days, and waits for a confirmation. */
	pendingRemoval?: { removing: number; of: number } | null;
	/** No reason is mapped, so synced rows stay as they are. */
	unmapped?: boolean;
};

export type AbsenceIoHeldBack = {
	userId: string;
	date: string;
	why: "locked_month" | "day_full";
};

// One absence.io account per organization. The key is the credential every
// pass signs its requests with: sealed at rest (`lib/secret-box.ts`), never
// returned, and only `absenceIoService` opens it. `keyHint` is all a card shows.
// The sync state sits on the same row because there is exactly one of it.
export const absenceIoConnection = pgTable(
	"absence_io_connection",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: org(),
		keyId: text("key_id").notNull(),
		apiKey: text("api_key").notNull(),
		keyHint: text("key_hint").notNull(),
		connectedByUserId: text("connected_by_user_id").references(() => user.id, {
			onDelete: "set null",
		}),
		// yyyy-MM-dd. The sync ignores every day before it.
		syncStart: text("sync_start").notNull(),
		manualMode: absenceManualMode("manual_mode").notNull().default("redirect"),
		holidaySource: absenceHolidaySource("holiday_source")
			.notNull()
			.default("farmer"),
		lastRunAt: ts("last_run_at"),
		lastCounts: jsonb("last_counts").$type<AbsenceIoRunState>(),
		lastError: text("last_error"),
		// Emails of absence.io people that match no member.
		unmatched: jsonb("unmatched").$type<string[]>().notNull().default([]),
		heldBack: jsonb("held_back")
			.$type<AbsenceIoHeldBack[]>()
			.notNull()
			.default([]),
		reasons: jsonb("reasons")
			.$type<AbsenceIoReasonInfo[]>()
			.notNull()
			.default([]),
		// The company holiday set, deduplicated by date. `holidaysFetchedAt` is
		// null until a pass has read it, so a reader can fall back.
		holidays: jsonb("holidays")
			.$type<{ date: string; name: string }[]>()
			.notNull()
			.default([]),
		holidaysFetchedAt: ts("holidays_fetched_at"),
		...stamps,
	},
	(t) => [unique("absence_io_connection_org_unq").on(t.organizationId)],
);

// Which Farmer absence task an absence.io reason books. No row, or a null
// task, means Skip. `reasonName` is a snapshot, so the map stays readable when
// absence.io renames or removes the reason.
export const absenceIoReason = pgTable(
	"absence_io_reason",
	{
		id: uuid("id").primaryKey().defaultRandom(),
		organizationId: org(),
		reasonId: text("reason_id").notNull(),
		reasonName: text("reason_name").notNull(),
		taskId: uuid("task_id").references(() => task.id, { onDelete: "set null" }),
		note: text("note").notNull().default(""),
		...stamps,
	},
	(t) => [
		unique("absence_io_reason_org_reason_unq").on(t.organizationId, t.reasonId),
		index("absence_io_reason_task_idx").on(t.taskId),
	],
);
