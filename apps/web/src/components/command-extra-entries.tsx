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
import {
	type DisplayPref,
	setDisplayPref,
	useDisplayPrefReader,
} from "#/lib/display-prefs.ts";
import { requestStopTimer, useCanStopTimer } from "#/lib/timer-events.ts";
import { myOrganizationsQuery } from "#/queries/organization.ts";

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

// The Display switches the bar can flip. One line each; remove a line when
// its switch leaves Preferences → Display (the plain font goes with #278).
const DISPLAY_TOGGLES: {
	name: DisplayPref;
	label: string;
	keywords: string[];
}[] = [
	{ name: "highContrast", label: "high contrast", keywords: ["accessibility"] },
	{
		name: "lessMotion",
		label: "less movement",
		keywords: ["motion", "animation"],
	},
	{ name: "compactTables", label: "compact tables", keywords: ["density"] },
	{ name: "boringFont", label: "the plain font", keywords: ["boring font"] },
];

export type EntryList = { entries: Entry[]; pending: boolean };

type Run = (action: () => void) => () => void;
type Navigate = ReturnType<typeof useNavigate>;

function displayEntries(isOn: (name: DisplayPref) => boolean, run: Run) {
	return DISPLAY_TOGGLES.map(({ name, label, keywords }): Entry => {
		const on = isOn(name);
		const text = `${on ? "Turn off" : "Turn on"} ${label}`;
		return {
			id: `action:display:${name}`,
			group: "Actions",
			fields: [text, label],
			keywords: ["display", "preference", ...keywords],
			label: text,
			icon: <SlidersHorizontalIcon className={ICON_CLASS} />,
			run: run(() => setDisplayPref(name, !on)),
		};
	});
}

function orgEntries(
	organizations: { slug: string; name: string }[],
	orgSlug: string,
	navigate: Navigate,
	run: Run,
): Entry[] {
	const rows = organizations.map((org): Entry => ({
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
	return [...rows, all];
}

type TimerState = { paused: boolean } | null;

function timerEntries(
	timer: TimerState,
	canStop: boolean,
	controls: { pause: () => void; resume: () => void },
	go: () => void,
	run: Run,
): Entry[] {
	const keywords = ["stopwatch", "clock"];
	if (!timer) {
		return [
			{
				id: "action:timer-start",
				group: "Actions",
				fields: ["Go to Time to start a timer"],
				keywords: [...keywords, "start a timer"],
				label: "Go to Time to start a timer",
				icon: <TimerIcon className={ICON_CLASS} />,
				run: run(go),
			},
		];
	}
	const toggle = timer.paused ? "Resume the timer" : "Pause the timer";
	const stop: Entry = {
		id: "action:timer-stop",
		group: "Actions",
		fields: ["Stop the timer"],
		keywords,
		label: "Stop the timer",
		icon: <StopIcon className={ICON_CLASS} />,
		run: run(requestStopTimer),
	};
	return [
		...(canStop ? [stop] : []),
		{
			id: "action:timer-pause",
			group: "Actions",
			fields: [toggle],
			keywords,
			label: toggle,
			icon: timer.paused ? (
				<PlayIcon className={ICON_CLASS} />
			) : (
				<PauseIcon className={ICON_CLASS} />
			),
			run: run(timer.paused ? controls.resume : controls.pause),
		},
	];
}

/** Switch organization, Display switches and the timer: the actions that need
 *  no page of their own. */
export function useExtraEntries(
	orgSlug: string,
	singleOrg: boolean,
	close: () => void,
): EntryList {
	const navigate = useNavigate();
	const { data: organizations, isPending } = useQuery({
		...myOrganizationsQuery(orgSlug),
		enabled: !singleOrg,
	});
	const { timer } = useTimer(orgSlug);
	const { pause, resume } = useTimerControls(orgSlug);
	const isOn = useDisplayPrefReader();
	const canStop = useCanStopTimer();
	const mutatePause = pause.mutate;
	const mutateResume = resume.mutate;
	// The reader's own running timer; one elsewhere has no controls here.
	const own = timer && timer.droppedAt == null && timer.here ? timer : null;
	const paused = own ? own.paused : null;

	const entries = useMemo(() => {
		const run: Run = (action) => () => {
			close();
			action();
		};
		const goTime = () => {
			void navigate({ to: "/$orgSlug/time", params: { orgSlug } });
		};
		return [
			...timerEntries(
				paused === null ? null : { paused },
				canStop,
				{ pause: () => mutatePause(), resume: () => mutateResume() },
				goTime,
				run,
			),
			...displayEntries(isOn, run),
			...(singleOrg
				? []
				: orgEntries(organizations ?? [], orgSlug, navigate, run)),
		];
	}, [
		organizations,
		paused,
		canStop,
		mutatePause,
		mutateResume,
		isOn,
		singleOrg,
		orgSlug,
		navigate,
		close,
	]);
	return { entries, pending: !singleOrg && isPending };
}
