import type { AppReach } from "@farmer/core/services";

/** The one sentence under "Send reminders to" that says where the next
 *  reminder goes. The words follow the mobile app (`you/preferences.tsx`). */
export const APP_CHANNEL_NOTE =
	"Sent to the app if a phone allows notifications, otherwise to Slack.";

/** What the person's phones change about the choice. Null when no note is
 *  needed: a phone allows notifications, so "The app" works. */
export const appChannelStatus = (reach: AppReach): string | null => {
	if (reach.allowing > 0) return null;
	if (reach.phones > 0) {
		return "Phone notifications are off. Reminders go to Slack.";
	}
	return "No phone signed in. Reminders go to Slack.";
};
