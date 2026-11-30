import { useRouterState } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";

import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { ASSISTANT_ITEM, isNavItemActive } from "#/lib/nav-items.ts";

// Wider than 16:9, where the frame cap leaves ground on both sides.
const WIDE_QUERY = "(min-aspect-ratio: 17/9) and (min-width: 2200px)";

const subscribeWide = (onChange: () => void) => {
	const query = window.matchMedia(WIDE_QUERY);
	query.addEventListener("change", onChange);
	return () => query.removeEventListener("change", onChange);
};

/** Whether the screen has room for the assistant panel. False on the server. */
export function useWideScreen() {
	return useSyncExternalStore(
		subscribeWide,
		() => window.matchMedia(WIDE_QUERY).matches,
		() => false,
	);
}

// Per device, like the nav's collapsed state: a closed panel stays closed.
const HIDDEN_KEY = "farmer:assistant-rail-hidden";
const listeners = new Set<() => void>();
// Used when the storage throws (a blocked or a private mode store).
let hiddenInMemory = false;

function readHidden() {
	try {
		return localStorage.getItem(HIDDEN_KEY) === "1";
	} catch {
		return hiddenInMemory;
	}
}

export function setRailHidden(hidden: boolean) {
	hiddenInMemory = hidden;
	try {
		if (hidden) localStorage.setItem(HIDDEN_KEY, "1");
		else localStorage.removeItem(HIDDEN_KEY);
	} catch {
		// The memory copy keeps the choice until the reload.
	}
	for (const listener of listeners) listener();
}

export function toggleRailHidden() {
	setRailHidden(!readHidden());
}

const subscribeHidden = (onChange: () => void) => {
	listeners.add(onChange);
	// Another tab closed or opened the panel.
	const onStorage = (event: StorageEvent) => {
		if (event.key === HIDDEN_KEY) onChange();
	};
	window.addEventListener("storage", onStorage);
	return () => {
		listeners.delete(onChange);
		window.removeEventListener("storage", onStorage);
	};
};

/** Whether the person closed the assistant panel on this device. */
export function useRailHidden() {
	return useSyncExternalStore(subscribeHidden, readHidden, () => false);
}

/**
 * The nav row that offers to open the closed panel, or null. Not beside an
 * icon-only row: there is no room for it. Not on the assistant page, where the
 * panel does not show.
 */
export function useRailReopenRow(
	assistantAvailable: boolean,
	collapsed: boolean,
) {
	const wide = useWideScreen();
	const hidden = useRailHidden();
	const orgSlug = useOrgSlug();
	const onAssistant = useRouterState({
		select: (s) =>
			isNavItemActive(s.location.pathname, ASSISTANT_ITEM.to, orgSlug),
	});
	const offer = assistantAvailable && wide && hidden && !collapsed;
	return offer && !onAssistant ? ASSISTANT_ITEM.to : null;
}
