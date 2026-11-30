import { useSyncExternalStore } from "react";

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

function readHidden() {
	try {
		return localStorage.getItem(HIDDEN_KEY) === "1";
	} catch {
		return false;
	}
}

export function setRailHidden(hidden: boolean) {
	try {
		if (hidden) localStorage.setItem(HIDDEN_KEY, "1");
		else localStorage.removeItem(HIDDEN_KEY);
	} catch {
		// Private mode: the choice then lasts until the reload.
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
 * icon-only row: there is no room for it.
 */
export function useRailReopenRow(
	assistantAvailable: boolean,
	collapsed: boolean,
) {
	const wide = useWideScreen();
	const hidden = useRailHidden();
	return assistantAvailable && wide && hidden && !collapsed
		? "/$orgSlug/assistant"
		: null;
}
