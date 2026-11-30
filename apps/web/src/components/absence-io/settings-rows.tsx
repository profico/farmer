import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { DatePicker } from "#/components/ui/date-picker.tsx";
import { SettingList, SettingRow } from "#/components/ui/page-header.tsx";
import {
	SegmentedControl,
	SegmentedControlItem,
} from "#/components/ui/segmented-control.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import {
	absenceIoPolicyQuery,
	absenceIoStatusQuery,
} from "#/queries/absence-io.ts";
import { queryKeys } from "#/queries/keys.ts";
import { updateAbsenceIoSettings } from "#/server/absence-io.ts";

import type { AbsenceIoStatus } from "./types.ts";

type Patch = Parameters<typeof updateAbsenceIoSettings>[0]["data"];

/** Sync start, who books time off, and where holidays come from. */
export function SettingsRows({ status }: { status: AbsenceIoStatus }) {
	const orgSlug = useOrgSlug();
	const queryClient = useQueryClient();

	const update = useMutation({
		mutationFn: (data: Patch) => updateAbsenceIoSettings({ data }),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: absenceIoStatusQuery(orgSlug).queryKey,
				}),
				queryClient.invalidateQueries({
					queryKey: absenceIoPolicyQuery(orgSlug).queryKey,
				}),
				// The holiday source moves the calendar and the alignment notice.
				queryClient.invalidateQueries({
					queryKey: [...queryKeys(orgSlug).holidays],
				}),
			]);
			toast.success("Saved");
		},
		onError: (error) => toast.error(error.message ?? "Could not save"),
	});

	return (
		<SettingList>
			<SettingRow
				title="Sync start"
				description="Days before this date are not synced. The history check compares them."
				action={
					<DatePicker
						value={status.syncStart}
						onValueChange={(next) => next && update.mutate({ syncStart: next })}
					/>
				}
			/>
			<SettingRow
				title="Book time off"
				description="Where people book vacation and sick leave."
				action={
					<SegmentedControl>
						<SegmentedControlItem
							active={status.manualMode === "redirect"}
							onClick={() => update.mutate({ manualMode: "redirect" })}
						>
							Send people to absence.io
						</SegmentedControlItem>
						<SegmentedControlItem
							active={status.manualMode === "allowed"}
							onClick={() => update.mutate({ manualMode: "allowed" })}
						>
							Allow booking in Farmer
						</SegmentedControlItem>
					</SegmentedControl>
				}
			/>
			<SettingRow
				title="Holidays"
				description="Which holiday calendar compliance and absence use."
				action={
					<SegmentedControl>
						<SegmentedControlItem
							active={status.holidaySource === "farmer"}
							onClick={() => update.mutate({ holidaySource: "farmer" })}
						>
							Farmer
						</SegmentedControlItem>
						<SegmentedControlItem
							active={status.holidaySource === "absence_io"}
							onClick={() => update.mutate({ holidaySource: "absence_io" })}
						>
							Prefer absence.io
						</SegmentedControlItem>
					</SegmentedControl>
				}
			/>
		</SettingList>
	);
}
