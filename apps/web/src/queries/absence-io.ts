import { queryOptions } from "@tanstack/react-query";

import { getAbsenceIoPolicy, getAbsenceIoStatus } from "#/server/absence-io.ts";

import { queryKeys } from "./keys.ts";

/** Whether the workspace syncs with absence.io, for any member. */
export const absenceIoPolicyQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).absenceIo, "policy"],
		queryFn: () => getAbsenceIoPolicy(),
		staleTime: 60_000,
	});

/** Everything the settings card shows. Admins only. */
export const absenceIoStatusQuery = (org: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).absenceIo, "status"],
		queryFn: () => getAbsenceIoStatus(),
	});
