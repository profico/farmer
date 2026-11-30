import {
	isServer,
	queryOptions,
	type QueryClient,
} from "@tanstack/react-query";

import { getPublicAppConfig } from "#/server/config.ts";
import { enterOrganization } from "#/server/organization.ts";

import { platformKeys, queryKeys } from "./keys.ts";

// The two questions the `/$orgSlug` layout asks before every page. Cached, so
// a page already visited opens with no round trip. Nothing on the server
// trusts the answer: each server function resolves the workspace and the role
// again (`orgMiddleware`).
const enteredQuery = (orgSlug: string) =>
	queryOptions({
		queryKey: [...queryKeys(orgSlug).entered],
		queryFn: () => enterOrganization({ data: orgSlug }),
		staleTime: 60_000,
	});

const publicConfigQuery = queryOptions({
	queryKey: [...platformKeys.publicConfig],
	queryFn: () => getPublicAppConfig(),
	staleTime: 5 * 60_000,
});

// The workspace this tab last entered. Module state is safe here: it is read
// in the browser only, where there is one tab per module instance.
let lastEnteredSlug: string | null = null;

/**
 * `enterOrganization` and the public config, from the cache where it can.
 *
 * Never cached on the server: the answer holds the session, and the SSR
 * integration would write every cached query into the page's HTML.
 *
 * Only an "entered" answer stays cached. A signed-out or "elsewhere" answer
 * redirects, and the next try must ask the server again.
 */
export const enterWorkspace = async (
	queryClient: QueryClient,
	orgSlug: string,
) => {
	if (isServer) {
		return Promise.all([
			enterOrganization({ data: orgSlug }),
			getPublicAppConfig(),
		]);
	}
	const entered = enteredQuery(orgSlug);
	// A switch to another workspace always asks: `enterOrganization` moves the
	// session's active organization, which a call with no workspace still reads.
	if (orgSlug !== lastEnteredSlug) {
		queryClient.removeQueries({ queryKey: entered.queryKey });
		lastEnteredSlug = orgSlug;
	}
	const answers = await Promise.all([
		queryClient.ensureQueryData({ ...entered, revalidateIfStale: true }),
		queryClient.ensureQueryData({
			...publicConfigQuery,
			revalidateIfStale: true,
		}),
	]);
	if (answers[0].kind !== "entered") {
		queryClient.removeQueries({ queryKey: entered.queryKey });
	}
	return answers;
};

/** Forget both answers, after a change to the session, a role, the workspace
 *  or the instance. A remove, not an invalidate: `revalidateIfStale` would
 *  serve a stale answer once more. The layout asks again on the next
 *  navigation, or at once with `router.invalidate()`. */
export const forgetEntered = (queryClient: QueryClient) => {
	// Every workspace's entry: the session behind them all changed.
	queryClient.removeQueries({ queryKey: [queryKeys("").entered[0]] });
	queryClient.removeQueries({ queryKey: [...platformKeys.publicConfig] });
};
