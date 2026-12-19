import { useSyncExternalStore } from "react";

// The Stop dialog lives in the sidebar timer card. The card registers its
// handler here while it is mounted, so the command bar offers Stop only when
// it can work. One card exists, so there is one slot.
let handler: (() => void) | null = null;
const watchers = new Set<() => void>();
const notify = () => watchers.forEach((watch) => watch());

/** Registers the card's stop handler. Returns the way to remove it. */
export function onStopTimer(next: () => void) {
	handler = next;
	notify();
	return () => {
		if (handler !== next) return;
		handler = null;
		notify();
	};
}

export const requestStopTimer = () => handler?.();

/** Whether a mounted card can take a stop request. */
export function useCanStopTimer() {
	return useSyncExternalStore(
		(watch) => {
			watchers.add(watch);
			return () => watchers.delete(watch);
		},
		() => handler !== null,
		() => false,
	);
}
