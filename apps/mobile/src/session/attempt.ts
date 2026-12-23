/**
 * Which sign-in attempt may still keep a session. A screen can stay mounted
 * under a newer one, so the number is one for the whole app.
 */

let latest = 0;

/** A screen's own attempt, or 0 after a cancel or leaving the screen. */
export type ScreenAttempt = { current: number };

/** Ends the attempts that run now, on every screen. */
export const endAttempts = () => {
	latest += 1;
};

/** A new attempt of a screen, and its number. */
export const beginAttempt = (screen: ScreenAttempt) => {
	endAttempts();
	screen.current = latest;
	return latest;
};

export const isCurrentAttempt = (screen: ScreenAttempt, mine: number) =>
	mine === latest && mine === screen.current;
