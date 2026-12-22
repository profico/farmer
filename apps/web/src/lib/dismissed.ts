import { useCallback, useSyncExternalStore } from "react";

// What a person dismissed, per device. The value says for how long: the caller
// compares it with the value that counts as dismissed today.

const CHANGE_EVENT = "farmer:dismissed";
/** Holds the choice for this page when the browser refuses storage. */
const memory = new Map<string, string>();

const read = (key: string): string | null => {
	try {
		return memory.get(key) ?? localStorage.getItem(key);
	} catch {
		return memory.get(key) ?? null;
	}
};

const subscribe = (onChange: () => void) => {
	window.addEventListener(CHANGE_EVENT, onChange);
	window.addEventListener("storage", onChange);
	return () => {
		window.removeEventListener(CHANGE_EVENT, onChange);
		window.removeEventListener("storage", onChange);
	};
};

/** Whether `key` holds `value`, and the way to set it. Server-renders as
 *  dismissed, so nothing flashes for a person who dismissed it. */
export function useDismissed(
	key: string,
	value: string,
): readonly [boolean, () => void] {
	const dismissed = useSyncExternalStore(
		subscribe,
		() => read(key) === value,
		() => true,
	);
	const dismiss = useCallback(() => {
		try {
			localStorage.setItem(key, value);
		} catch {
			memory.set(key, value);
		}
		window.dispatchEvent(new Event(CHANGE_EVENT));
	}, [key, value]);
	return [dismissed, dismiss];
}
