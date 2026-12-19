import {
	ArrowsLeftRightIcon,
	CirclesFourIcon,
	PauseIcon,
	PlayIcon,
	SlidersHorizontalIcon,
	StopIcon,
	TimerIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import type { Entry } from "#/components/command-entries.tsx";
import { useTimerControls } from "#/components/time/timer-dialogs.tsx";
import { useTimer } from "#/hooks/use-timer.ts";
import { useDisplayPref } from "#/lib/display-prefs.ts";
import { requestStopTimer, useCanStopTimer } from "#/lib/timer-events.ts";
import { myOrganizationsQuery } from "#/queries/organization.ts";

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

type Flag = readonly [on: boolean, set: (next: boolean) => void];

/** Each Display preference as a switch the bar can flip. */
function displayEntries(
	flags: { label: string; flag: Flag; keywords: string[] }[],
	run: (action: () => void) => () => void,
): Entry[] {
	return flags.map(({ label, flag: [on, set], keywords }): Entry => {
		const text = `${on ? "Turn off" : "Turn on"} ${label}`;
		return {
			id: `action:display:${label}`,
			group: "Actions",
			fields: [text, label],
			keywords: ["display", "preference", ...keywords],
			label: text,
			icon: <SlidersHorizontalIcon className={ICON_CLASS} />,
			run: run(() => set(!on)),
		};
	});
}

/** Switch organization, Display switches and the timer: the actions that need
 *  no page of their own. */
export function useExtraEntries(orgSlug: string, close: () => void): Entry[] {
	const navigate = useNavigate();
	const { data: organizations } = useQuery(myOrganizationsQuery(orgSlug));
	const { timer } = useTimer(orgSlug);
	const { pause, resume } = useTimerControls(orgSlug);
	const contrast = useDisplayPref("highContrast");
	const motion = useDisplayPref("lessMotion");
	const compact = useDisplayPref("compactTables");
	const font = useDisplayPref("boringFont");
	const canStop = useCanStopTimer();
	const mutatePause = pause.mutate;
	const mutateResume = resume.mutate;

	return useMemo(() => {
		const run = (action: () => void) => () => {
			close();
			action();
		};
		const stopEntry: Entry = {
			id: "action:timer-stop",
			group: "Actions",
			fields: ["Stop the timer"],
			keywords: ["stopwatch", "clock"],
			label: "Stop the timer",
			icon: <StopIcon className={ICON_CLASS} />,
			run: run(requestStopTimer),
		};
		const own = timer && timer.droppedAt == null && timer.here ? timer : null;
		const timerEntries: Entry[] = own
			? [
					...(canStop ? [stopEntry] : []),
					{
						id: "action:timer-pause",
						group: "Actions",
						fields: [own.paused ? "Resume the timer" : "Pause the timer"],
						keywords: ["stopwatch", "clock"],
						label: own.paused ? "Resume the timer" : "Pause the timer",
						icon: own.paused ? (
							<PlayIcon className={ICON_CLASS} />
						) : (
							<PauseIcon className={ICON_CLASS} />
						),
						run: run(() => (own.paused ? mutateResume() : mutatePause())),
					},
				]
			: [
					{
						id: "action:timer-start",
						group: "Actions",
						fields: ["Start a timer"],
						keywords: ["stopwatch", "clock"],
						label: "Start a timer",
						icon: <TimerIcon className={ICON_CLASS} />,
						run: run(() => {
							void navigate({ to: "/$orgSlug/time", params: { orgSlug } });
						}),
					},
				];
		const orgs = (organizations ?? []).map((org): Entry => ({
			id: `org:${org.slug}`,
			group: "Organizations",
			fields: [org.name, "switch organization"],
			label: org.name,
			detail: org.slug === orgSlug ? "current" : null,
			icon: <ArrowsLeftRightIcon className={ICON_CLASS} />,
			run: run(() => {
				void navigate({ to: "/$orgSlug", params: { orgSlug: org.slug } });
			}),
		}));
		const all: Entry = {
			id: "org:all",
			group: "Organizations",
			fields: ["All organizations", "switch organization"],
			label: "All organizations",
			icon: <CirclesFourIcon className={ICON_CLASS} />,
			run: run(() => {
				void navigate({ to: "/choose-organization" });
			}),
		};
		return [
			...timerEntries,
			...displayEntries(
				[
					{
						label: "high contrast",
						flag: contrast,
						keywords: ["accessibility"],
					},
					{
						label: "less movement",
						flag: motion,
						keywords: ["motion", "animation"],
					},
					{ label: "compact tables", flag: compact, keywords: ["density"] },
					{
						label: "the plain font",
						flag: font,
						keywords: ["boring font", "sans"],
					},
				],
				run,
			),
			...orgs,
			all,
		];
	}, [
		organizations,
		timer,
		canStop,
		mutatePause,
		mutateResume,
		contrast,
		motion,
		compact,
		font,
		orgSlug,
		navigate,
		close,
	]);
}
