import { GithubLogoIcon, type Icon, SparkleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";

import { useToday } from "#/hooks/use-today.ts";
import { autoTrackNotice } from "#/lib/auto-track-notice.ts";
import { useDismissed } from "#/lib/dismissed.ts";
import { githubConnectionStatusQuery } from "#/queries/github.ts";
import { googleCalendarStatusQuery } from "#/queries/google-calendar.ts";
import { integrationSettingsQuery } from "#/queries/integration-settings.ts";

export type Notice = {
	id: string;
	icon: Icon;
	/** Something is broken, not only available. */
	broken: boolean;
	title: string;
	body: string;
	action: string;
	to: "/$orgSlug/settings/integrations";
	dismiss: () => void;
};

const STALE_MS = 5 * 60_000;

/** What the app has to tell the person, the most important first. The sidebar
 *  and the phone's More sheet show it as one stack. */
export function useNotices(orgSlug: string, timezone: string): Notice[] {
	const today = useToday(timezone);
	// A broken connection comes back the next day: only a new authorization ends
	// it, and until then no commit syncs and nothing else says so.
	const [reconnectDismissed, dismissReconnect] = useDismissed(
		`farmer:github-reconnect-dismissed:${orgSlug}`,
		today,
	);
	const [autoTrackDismissed, dismissAutoTrack] = useDismissed(
		`farmer:auto-track-nag-dismissed:${orgSlug}`,
		"1",
	);
	// These call GitHub and Google, so a dismissed notice does not ask.
	const github = useQuery({
		...githubConnectionStatusQuery(orgSlug),
		enabled: !reconnectDismissed || !autoTrackDismissed,
		staleTime: STALE_MS,
	});
	const google = useQuery({
		...googleCalendarStatusQuery(orgSlug),
		enabled: !autoTrackDismissed,
		staleTime: STALE_MS,
	});
	const settings = useQuery({
		...integrationSettingsQuery(orgSlug),
		enabled: !autoTrackDismissed,
		staleTime: STALE_MS,
	});

	const notices: Notice[] = [];
	if (!reconnectDismissed && github.data?.needsReconnect) {
		notices.push({
			id: "github-reconnect",
			icon: GithubLogoIcon,
			broken: true,
			title: "Reconnect GitHub",
			body: "Commits and pull requests are not syncing.",
			action: "Reconnect",
			to: "/$orgSlug/settings/integrations",
			dismiss: dismissReconnect,
		});
	}
	if (!autoTrackDismissed && github.data && google.data && settings.data) {
		const text = autoTrackNotice({
			githubConnected: github.data.connected,
			githubOn: settings.data.githubSyncCommitsAsWorkTime,
			googleConnected: google.data.connected,
			googleOn: settings.data.googleAutoSyncMeetings,
		});
		if (text) {
			notices.push({
				id: "auto-track",
				icon: SparkleIcon,
				broken: false,
				...text,
				action: "Set up",
				to: "/$orgSlug/settings/integrations",
				dismiss: dismissAutoTrack,
			});
		}
	}
	return notices;
}
