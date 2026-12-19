import { useSyncExternalStore } from "react";

// The Stop dialog lives in the sidebar timer card. The card registers here
// while it is mounted, so the command bar offers Stop only when it can work.
const handlers = new Set<() => void>();
const watchers = new Set<() => void>();
const notify = () => watchers.forEach((watch) => watch());

/** Registers the card's stop handler. Returns the way to remove it. */
export function onStopTimer(handler: () => void) {
	handlers.add(handler);
	notify();
	return () => {
		handlers.delete(handler);
		notify();
	};
}

export const requestStopTimer = () => handlers.forEach((handler) => handler());

/** Whether a mounted card can take a stop request. */
export function useCanStopTimer() {
	return useSyncExternalStore(
		(watch) => {
			watchers.add(watch);
			return () => watchers.delete(watch);
		},
		() => handlers.size > 0,
		() => false,
	);
}
