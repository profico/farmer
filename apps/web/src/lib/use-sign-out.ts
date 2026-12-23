import { usePostHog } from "@posthog/react";
import { useRouter } from "@tanstack/react-router";

import { authClient } from "#/lib/auth-client.ts";
import { disablePushBeforeSignOut } from "#/lib/push.ts";
import { forgetEntered } from "#/queries/entered.ts";

/** Signs out, drops the cached workspace and reloads the route guards. */
export function useSignOut() {
	const router = useRouter();
	const posthog = usePostHog();
	return async () => {
		await disablePushBeforeSignOut();
		await authClient.signOut();
		posthog.reset();
		forgetEntered(router.options.context.queryClient);
		await router.invalidate();
	};
}
