import { SparkleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { z } from "zod";

import { ChatThread } from "#/components/assistant/chat-thread.tsx";
import { MenuPath } from "#/components/menu-path.tsx";
import { PageFull } from "#/components/ui/page-header.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import {
	assistantSettingsQuery,
	conversationQuery,
	conversationsQuery,
} from "#/queries/assistant.ts";

// The open conversation lives in the URL, not in component state.
//
// It has to: the thread list is in the SIDEBAR now, which is mounted by the
// layout route and knows nothing about this component. The URL is the one place
// both can read and write. It also makes a conversation linkable and survives a
// reload, which the old local state did not.
const searchSchema = z.object({ c: z.uuid().optional() });

export const Route = createFileRoute("/$orgSlug/assistant")({
	validateSearch: searchSchema,
	// The deployment switch (`ASSISTANT_ENABLED`), resolved by the layout route's
	// `getPublicAppConfig` call so this costs no extra round trip. Sending them
	// home rather than rendering an explanation: an operator-level switch is not
	// something the reader can act on, and the nav row is gone anyway, so the
	// only way to arrive here is a stale tab or a typed URL.
	beforeLoad: ({ context, params }) => {
		if (!context.assistantEnabled) {
			throw redirect({ to: "/$orgSlug", params: { orgSlug: params.orgSlug } });
		}
	},
	// The open thread is a search param, so it has to be a loader dep or the
	// router treats every conversation as the same navigation and preloads
	// nothing for it.
	loaderDeps: ({ search }) => ({ c: search.c }),
	loader: async ({ context, params, deps }) => {
		// Awaited on the server, warmed on the client, and the difference is
		// whether there is already a screen to look at.
		//
		// Server: this is somebody opening a link to a thread, and nothing is
		// rendered yet — so the document may as well contain the transcript. It
		// then arrives whole and already scrolled to its newest message, instead
		// of painting the empty "What can I help with?" screen for as long as one
		// round trip takes and then replacing it.
		//
		// Client: `defaultPreload: "intent"` runs this while the pointer is still
		// approaching a thread in the sidebar, so the transcript is usually cached
		// before the click lands. When it is not — a touch, a keyboard, a fast
		// click — the page keeps showing the thread you were reading and swaps
		// when the new one lands (`placeholderData` in `ChatThread`). Blocking the
		// route instead would replace a readable screen with a pending one.
		if (deps.c) {
			const thread = conversationQuery(params.orgSlug, deps.c);
			if (import.meta.env.SSR)
				await context.queryClient.ensureQueryData(thread);
			else void context.queryClient.prefetchQuery(thread);
		}
		await Promise.all([
			context.queryClient.ensureQueryData(
				assistantSettingsQuery(params.orgSlug),
			),
			context.queryClient.ensureQueryData(conversationsQuery(params.orgSlug)),
		]);
	},
	component: AssistantPage,
});

function AssistantPage() {
	const orgSlug = useOrgSlug();
	const navigate = useNavigate();
	const conversationId = Route.useSearch().c ?? null;
	const { organization } = Route.useRouteContext();
	const { data: settings } = useQuery(assistantSettingsQuery(orgSlug));

	if (settings?.keyUnreadable) {
		return (
			<PageFull>
				<div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
					<SparkleIcon className="size-8 text-faint" />
					<h1 className="h2">The assistant needs to be connected again</h1>
					<p className="lede max-w-[48ch]">
						The stored OpenRouter key can no longer be read. An admin can paste
						it again under <MenuPath steps={["Settings", "AI"]} />, and the
						assistant comes back with every conversation intact.
					</p>
				</div>
			</PageFull>
		);
	}

	if (!settings?.configured || !settings.enabled) {
		return (
			<PageFull>
				<div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
					<SparkleIcon className="size-8 text-faint" />
					<h1 className="h2">The assistant isn't connected</h1>
					<p className="lede max-w-[48ch]">
						An admin can connect this workspace's OpenRouter account under
						<MenuPath steps={["Settings", "AI"]} />. Until then there's nothing
						to ask.
					</p>
				</div>
			</PageFull>
		);
	}

	return (
		<PageFull padded={false} className="overflow-hidden">
			<div className="flex min-h-0 flex-1">
				<ChatThread
					variant="page"
					conversationId={conversationId}
					timezone={organization.timezone}
					// `replace`, so the empty composer and the thread it became are one
					// entry in history — Back should leave the assistant, not undo the act
					// of starting to type.
					onConversationChange={(id) =>
						navigate({
							to: "/$orgSlug/assistant",
							params: { orgSlug },
							search: { c: id },
							replace: true,
						})
					}
				/>
			</div>
		</PageFull>
	);
}
