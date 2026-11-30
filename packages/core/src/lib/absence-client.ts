// The absence.io API: Hawk-signed POST queries, paged, parsed strictly.
//
// Every failure throws `AbsenceIoError`. The sync treats a throw as "unknown",
// never as "nothing there": a half-read or empty answer must not remove rows.

import { createHash, createHmac, randomBytes } from "node:crypto";

import { z } from "zod";

import { externalFetch } from "./http";

const BASE_URL = "https://app.absence.io/api/v2/";
const CONTENT_TYPE = "application/json";
const PAGE_SIZE = 100;
// A runaway `totalCount` must not turn into an endless loop.
const MAX_PAGES = 200;

export type AbsenceIoCredentials = { keyId: string; key: string };

export class AbsenceIoError extends Error {
	constructor(
		readonly kind: "network" | "auth" | "http" | "parse" | "incomplete",
		message: string,
	) {
		super(message);
		this.name = "AbsenceIoError";
	}
}

const sha256Base64 = (value: string) =>
	createHash("sha256").update(value).digest("base64");

/** The Hawk `Authorization` header for one POST with a JSON body. */
export const hawkAuthorization = (input: {
	credentials: AbsenceIoCredentials;
	url: string;
	body: string;
	ts: number;
	nonce: string;
}): string => {
	const url = new URL(input.url);
	const hash = sha256Base64(`hawk.1.payload\n${CONTENT_TYPE}\n${input.body}\n`);
	const normalized = `${[
		"hawk.1.header",
		String(input.ts),
		input.nonce,
		"POST",
		url.pathname + url.search,
		url.hostname,
		"443",
		hash,
		"",
	].join("\n")}\n`;
	const mac = createHmac("sha256", input.credentials.key)
		.update(normalized)
		.digest("base64");
	return `Hawk id="${input.credentials.keyId}", ts="${input.ts}", nonce="${input.nonce}", hash="${hash}", mac="${mac}"`;
};

const idOf = z.union([
	z.string(),
	z.object({ _id: z.string() }).transform((value) => value._id),
]);

const reasonSchema = z.object({
	_id: z.string(),
	name: z.string(),
	countsAsWork: z.boolean().default(false),
	isHourly: z.boolean().default(false),
});

const userSchema = z.object({
	_id: z.string(),
	email: z.string().optional(),
	holidayIds: z.array(z.string()).default([]),
});

const absenceSchema = z.object({
	_id: z.string(),
	reasonId: idOf,
	assignedToId: idOf,
	status: z.number().optional(),
	days: z.array(
		z.object({
			date: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
			value: z.number(),
			weekend: z.boolean().default(false),
			holiday: z.boolean().default(false),
		}),
	),
});

const holidaySchema = z.object({
	_id: z.string(),
	name: z.string(),
	dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}/)),
});

export type AbsenceIoReason = z.infer<typeof reasonSchema>;
export type AbsenceIoUser = z.infer<typeof userSchema>;
export type AbsenceIoAbsence = z.infer<typeof absenceSchema>;
export type AbsenceIoHoliday = z.infer<typeof holidaySchema>;

const pageSchema = z.object({
	totalCount: z.number().int().nonnegative(),
	data: z.array(z.unknown()),
});

type AbsenceFilter = {
	reasonId?: { $in: string[] };
	start?: { $lte: string };
	end?: { $gte: string };
	_id?: { $in: string[] };
};
type AbsenceQuery = { filter: AbsenceFilter };
type Page = z.infer<typeof pageSchema>;

const postOnce = async (
	credentials: AbsenceIoCredentials,
	path: string,
	payload: AbsenceQuery & { skip: number; limit: number },
): Promise<Page> => {
	const url = `${BASE_URL}${path}`;
	const body = JSON.stringify(payload);
	const authorization = hawkAuthorization({
		credentials,
		url,
		body,
		ts: Math.floor(Date.now() / 1000),
		nonce: randomBytes(8).toString("hex"),
	});
	let response: Response;
	try {
		response = await externalFetch(url, {
			method: "POST",
			headers: { "Content-Type": CONTENT_TYPE, Authorization: authorization },
			body,
		});
	} catch {
		throw new AbsenceIoError("network", "absence.io could not be reached");
	}
	if (response.status === 401 || response.status === 403) {
		throw new AbsenceIoError("auth", "absence.io refused the API key");
	}
	if (!response.ok) {
		throw new AbsenceIoError("http", `absence.io answered ${response.status}`);
	}
	// A body that is not JSON parses as null and fails the page schema.
	const page = pageSchema.safeParse(await response.json().catch(() => null));
	if (!page.success) {
		throw new AbsenceIoError("parse", `absence.io ${path} page is malformed`);
	}
	return page.data;
};

/** Read every page of a query. Throws unless the whole set arrived: a row seen
 *  twice (a page that shifted) counts once, and the distinct ids must equal
 *  `totalCount`. */
const fetchAll = async <T extends { _id: string }>(
	credentials: AbsenceIoCredentials,
	path: string,
	query: AbsenceQuery,
	schema: z.ZodType<T>,
): Promise<T[]> => {
	const byId = new Map<string, T>();
	let fetched = 0;
	for (let page = 0; page < MAX_PAGES; page++) {
		const envelope = await postOnce(credentials, path, {
			skip: fetched,
			limit: PAGE_SIZE,
			...query,
		});
		const parsed = z.array(schema).safeParse(envelope.data);
		if (!parsed.success) {
			throw new AbsenceIoError(
				"parse",
				`absence.io ${path} rows are malformed`,
			);
		}
		fetched += parsed.data.length;
		for (const item of parsed.data) {
			if (!byId.has(item._id)) byId.set(item._id, item);
		}
		if (fetched >= envelope.totalCount) {
			if (byId.size === envelope.totalCount) return [...byId.values()];
			throw new AbsenceIoError(
				"incomplete",
				`absence.io ${path} gave ${byId.size} distinct rows of ${envelope.totalCount}`,
			);
		}
		// A short page before the total means the answer is incomplete.
		if (parsed.data.length < PAGE_SIZE) {
			throw new AbsenceIoError(
				"incomplete",
				`absence.io ${path} ended at ${fetched} of ${envelope.totalCount}`,
			);
		}
	}
	throw new AbsenceIoError(
		"incomplete",
		`absence.io ${path} has too many pages`,
	);
};

const startOfDay = (day: string) => `${day}T00:00:00.000Z`;

export const absenceClient = {
	listReasons: (credentials: AbsenceIoCredentials) =>
		fetchAll(credentials, "reasons", { filter: {} }, reasonSchema),

	listUsers: (credentials: AbsenceIoCredentials) =>
		fetchAll(credentials, "users", { filter: {} }, userSchema),

	/** Status 2 (active) absences of the given reasons that touch `from..to`.
	 *  absence.io answers only status 2 when the query names no status. */
	listAbsences: async (
		credentials: AbsenceIoCredentials,
		query: { reasonIds: string[]; from: string; to: string },
	) => {
		if (query.reasonIds.length === 0) return [];
		const rows = await fetchAll(
			credentials,
			"absences",
			{
				filter: {
					reasonId: { $in: query.reasonIds },
					start: { $lte: startOfDay(query.to) },
					end: { $gte: startOfDay(query.from) },
				},
			},
			absenceSchema,
		);
		return rows.filter((row) => row.status === undefined || row.status === 2);
	},

	listHolidays: async (credentials: AbsenceIoCredentials, ids: string[]) => {
		if (ids.length === 0) return [];
		return fetchAll(
			credentials,
			"holidays",
			{ filter: { _id: { $in: ids } } },
			holidaySchema,
		);
	},
};

export type AbsenceIoApi = typeof absenceClient;
