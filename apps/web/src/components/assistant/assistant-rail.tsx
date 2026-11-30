import {
	ArrowsOutSimpleIcon,
	NotePencilIcon,
	SidebarSimpleIcon,
	XIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useShortcutLabel } from "#/components/assistant/ask-assistant.tsx";
import { ChatThread } from "#/components/assistant/chat-thread.tsx";
import {
	setRailHidden,
	toggleRailHidden,
	useRailHidden,
	useWideScreen,
} from "#/components/assistant/rail-state.ts";
import { Button } from "#/components/ui/button.tsx";
import { ASSISTANT_ITEM, isNavItemActive } from "#/lib/nav-items.ts";
import {
	assistantSettingsQuery,
	conversationQuery,
} from "#/queries/assistant.ts";

/** Ctrl/Cmd J opens and closes the panel. */
function useToggleShortcut(enabled: boolean) {
	useEffect(() => {
		if (!enabled) return;
		const onKeyDown = (event: KeyboardEvent) => {
			const chord = event.metaKey || event.ctrlKey;
			if (!chord || event.shiftKey || event.altKey || event.isComposing) return;
			if (event.repeat) return;
			if (event.key.toLowerCase() !== "j") return;
			event.preventDefault();
			toggleRailHidden();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [enabled]);
}

const storageKey = (orgSlug: string) => `farmer:assistant-rail:${orgSlug}`;

function readStored(orgSlug: string) {
	try {
		return localStorage.getItem(storageKey(orgSlug));
	} catch {
		return null;
	}
}

function writeStored(orgSlug: string, id: string | null) {
	try {
		if (id) localStorage.setItem(storageKey(orgSlug), id);
		else localStorage.removeItem(storageKey(orgSlug));
	} catch {
		// Private mode: the rail then forgets the thread on reload.
	}
}

type AssistantRailProps = {
	orgSlug: string;
	timezone: string;
	assistantAvailable: boolean;
};

const REOPEN_ID = "assistant-rail-reopen";

/** Opens the closed panel. Sits on the sidebar's Assistant row, over its right end. */
export function ReopenRailButton() {
	const shortcut = useShortcutLabel("J");
	return (
		<Button
			variant="ghost"
			size="icon-xs"
			id={REOPEN_ID}
			aria-label="Open assistant panel"
			title={`Open assistant panel (${shortcut})`}
			onClick={() => setRailHidden(false)}
			className="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-foreground"
		>
			<SidebarSimpleIcon weight="regular" className="-scale-x-100" />
		</Button>
	);
}

/** The assistant beside the page, on a screen with room to spare. */
export function AssistantRail({
	orgSlug,
	timezone,
	assistantAvailable,
}: AssistantRailProps) {
	const wide = useWideScreen();
	const hidden = useRailHidden();
	const show = wide && !hidden;
	useToggleShortcut(wide && assistantAvailable);
	const pathname = useRouterState({ select: (s) => s.location.pathname });
	const { data: settings } = useQuery({
		...assistantSettingsQuery(orgSlug),
		enabled: assistantAvailable,
	});
	// Kept mounted after a close, until the close transition ends.
	const [kept, setKept] = useState(false);
	if (show && !kept) setKept(true);
	if (!kept || !assistantAvailable || settings?.keyUnreadable) return null;
	// Closed, not unmounted, on the assistant page, so it can slide out.
	const open = show && !isNavItemActive(pathname, ASSISTANT_ITEM.to, orgSlug);
	// Keyed so a workspace switch reads that workspace's stored thread.
	return (
		<RailPanel
			key={orgSlug}
			orgSlug={orgSlug}
			timezone={timezone}
			open={open}
			onClosed={() => {
				if (!show) setKept(false);
			}}
		/>
	);
}

function RailPanel({
	orgSlug,
	timezone,
	open,
	onClosed,
}: {
	orgSlug: string;
	timezone: string;
	open: boolean;
	onClosed: () => void;
}) {
	const closeShortcut = useShortcutLabel("J");
	const railRef = useRef<HTMLDivElement>(null);
	// `inert` drops the focus of a closed panel to <body>: hand it to the reopen
	// button first, while the focus is still inside.
	useLayoutEffect(() => {
		const focusInside = railRef.current?.contains(document.activeElement);
		if (!open && focusInside) document.getElementById(REOPEN_ID)?.focus();
	}, [open]);
	const [stored, setStored] = useState(() => readStored(orgSlug));
	const { data: thread, isError } = useQuery({
		...conversationQuery(orgSlug, stored ?? ""),
		enabled: Boolean(stored),
	});
	// A thread that was deleted or is unreadable falls back to a new chat. A
	// failed refetch of a loaded thread keeps it.
	const conversationId = isError && !thread ? null : stored;

	const change = (id: string | null) => {
		setStored(id);
		writeStored(orgSlug, id);
	};

	return (
		<div
			data-slot="assistant-rail"
			data-open={open || undefined}
			inert={!open}
			ref={railRef}
			onTransitionEnd={(event) => {
				// The island's fade runs in every motion mode; the width does not.
				const ended =
					event.target === event.currentTarget ||
					(event.propertyName === "opacity" &&
						event.target === event.currentTarget.firstElementChild);
				if (!open && ended) onClosed();
			}}
			className="app-rail sticky top-(--frame-pad) h-[calc(100*var(--svh)-2*var(--frame-pad))] shrink-0 self-stretch"
		>
			<aside className="app-rail-island island flex h-full w-(--rail-w) flex-col">
				{/* The page island's padding (`.island-pad`), so the title sits where a
				    page's eyebrow does. */}
				<div className="box-content flex h-8.5 shrink-0 items-center gap-1 pt-(--island-py) pr-[calc(var(--island-px)-0.5rem)] pl-(--island-px)">
					<h2 className="eyebrow-lg min-w-0 flex-1 truncate leading-normal">
						{thread?.conversation.title || "Assistant"}
					</h2>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="New chat"
						onClick={() => change(null)}
					>
						<NotePencilIcon />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Open full page"
						title="Open full page"
						nativeButton={false}
						render={
							<Link
								to="/$orgSlug/assistant"
								params={{ orgSlug }}
								search={{ c: conversationId ?? undefined }}
							/>
						}
					>
						<ArrowsOutSimpleIcon weight="regular" />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Close panel"
						title={`Close panel (${closeShortcut})`}
						onClick={() => setRailHidden(true)}
					>
						<XIcon weight="regular" />
					</Button>
				</div>
				<ChatThread
					variant="rail"
					conversationId={conversationId}
					onConversationChange={change}
					timezone={timezone}
				/>
			</aside>
		</div>
	);
}
