import {
	ArrowSquareOutIcon,
	CalendarCheckIcon,
	WarningIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";

import { Button, buttonVariants } from "#/components/ui/button.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { absenceIoPolicyQuery } from "#/queries/absence-io.ts";

const ABSENCE_IO_URL = "https://app.absence.io";

/** Whether the workspace syncs with absence.io, and what manual time off
 *  does then. One cached read, shared by every caller. */
export function useAbsenceIoPolicy() {
	const orgSlug = useOrgSlug();
	const { data } = useQuery(absenceIoPolicyQuery(orgSlug));
	return {
		connected: data?.connected ?? false,
		manualMode: data?.manualMode ?? null,
	};
}

/** True when the workspace syncs with absence.io and sends people there to
 *  book time off. */
export function useAbsenceIoRedirect(): boolean {
	const policy = useAbsenceIoPolicy();
	return policy.connected && policy.manualMode === "redirect";
}

/** Shown in place of a form that books time off by hand. */
export function AbsenceIoRedirectPanel({ onSkip }: { onSkip: () => void }) {
	return (
		<div className="grid justify-items-center gap-4 py-4 text-center">
			<CalendarCheckIcon className="size-10 text-muted-foreground" />
			<div className="grid gap-1.5">
				<p className="text-base font-medium">
					Time off is booked in absence.io
				</p>
				<p className="max-w-sm text-sm text-muted-foreground">
					Your workspace syncs with absence.io. Vacation, sick leave and paid
					leave show up here by themselves.
				</p>
			</div>
			<div className="grid justify-items-center gap-1">
				<a
					href={ABSENCE_IO_URL}
					target="_blank"
					rel="noopener noreferrer"
					className={buttonVariants()}
				>
					Open absence.io
					<ArrowSquareOutIcon className="size-4" />
				</a>
				<Button variant="ghost" size="sm" onClick={onSkip}>
					I only want to add it to Farmer
				</Button>
			</div>
		</div>
	);
}

/** The warning above the form after "I only want to add it to Farmer". */
export function NotInAbsenceIoBanner({ onBack }: { onBack: () => void }) {
	return (
		<output className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 p-3 text-sm">
			<WarningIcon className="mt-0.5 size-4 shrink-0 text-warn" />
			<p className="flex-1">
				This entry is not in absence.io. If absence.io later books the same day,
				its entry replaces this one.
			</p>
			<Button variant="ghost" size="sm" onClick={onBack}>
				Back
			</Button>
		</output>
	);
}
