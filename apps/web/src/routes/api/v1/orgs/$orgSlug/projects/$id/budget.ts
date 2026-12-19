import { type ApiBudgetUsage, toApiBudgetUsage } from "@farmer/core/api";
import { projectIdInput } from "@farmer/core/schema";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import {
	type ApiRequest,
	apiRoute,
	type OrgRowParams,
} from "#/server/api-route.ts";

const byId = z.object({ projectId: projectIdInput });

/**
 * `GET /api/v1/orgs/$orgSlug/projects/$id/budget` — the hours budget of a
 * project in its current window. Anyone who may log time on the project. The
 * answer is `null` when the project has no hours budget.
 */
export const Route = createFileRoute(
	"/api/v1/orgs/$orgSlug/projects/$id/budget",
)({
	server: {
		handlers: {
			GET: apiRoute({
				input: byId,
				raw: ({ params }: ApiRequest<OrgRowParams>) => ({
					projectId: params.id,
				}),
				run: async (ctx, { projectId }): Promise<ApiBudgetUsage | null> => {
					const { projectBudgetsService } =
						await import("@farmer/core/services");
					const usage = await projectBudgetsService.usage(ctx, projectId);
					return usage ? toApiBudgetUsage(usage) : null;
				},
			}),
		},
	},
});
