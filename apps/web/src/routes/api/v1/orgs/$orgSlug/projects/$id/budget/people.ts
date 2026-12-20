import { type ApiBudgetPeople, toApiBudgetPeople } from "@farmer/core/api";
import type { JsonRecord } from "@farmer/core/lib/json";
import { budgetPeopleInput } from "@farmer/core/schema";
import { createFileRoute } from "@tanstack/react-router";

import {
	type ApiRequest,
	apiRoute,
	type OrgRowParams,
} from "#/server/api-route.ts";

/** `GET .../budget/people?month=yyyy-MM`: the share lines of one month. Null without lines. */
export const Route = createFileRoute(
	"/api/v1/orgs/$orgSlug/projects/$id/budget/people",
)({
	server: {
		handlers: {
			GET: apiRoute({
				input: budgetPeopleInput,
				raw: ({ params, query }: ApiRequest<OrgRowParams>) => {
					const raw: JsonRecord = { projectId: params.id };
					const month = query.get("month");
					if (month !== null) raw.month = month;
					return raw;
				},
				run: async (
					ctx,
					{ projectId, month },
				): Promise<ApiBudgetPeople | null> => {
					const { projectSharesService } =
						await import("@farmer/core/services");
					const result = await projectSharesService.lines(ctx, projectId, {
						month: month ? `${month}-01` : undefined,
					});
					return result ? toApiBudgetPeople(result) : null;
				},
			}),
		},
	},
});
