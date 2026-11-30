import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { absenceIoStatusQuery } from "#/queries/absence-io.ts";
import { tasksForProjectQuery } from "#/queries/tasks.ts";
import {
	refreshAbsenceIoReasons,
	updateAbsenceIoReasons,
} from "#/server/absence-io.ts";

import type { AbsenceIoReason } from "./types.ts";

const SKIP = "skip";

type Draft = Record<string, { taskId: string; note: string }>;

const toDraft = (reasons: AbsenceIoReason[]): Draft =>
	Object.fromEntries(
		reasons.map((reason) => [
			reason.id,
			{ taskId: reason.taskId ?? SKIP, note: reason.note },
		]),
	);

/** Each absence.io reason maps to a Farmer absence task, or is skipped. */
export function ReasonMap({ reasons }: { reasons: AbsenceIoReason[] }) {
	const orgSlug = useOrgSlug();
	const queryClient = useQueryClient();
	const [draft, setDraft] = useState<Draft>(() => toDraft(reasons));
	const { data: tasks = [] } = useQuery(
		tasksForProjectQuery(orgSlug, undefined),
	);
	const absenceTasks = tasks.filter((task) => task.isAbsence);
	const items = [
		{ value: SKIP, label: "Skip" },
		...absenceTasks.map((task) => ({ value: task.id, label: task.name })),
	];

	const refreshStatus = () =>
		queryClient.invalidateQueries({
			queryKey: absenceIoStatusQuery(orgSlug).queryKey,
		});

	const save = useMutation({
		mutationFn: () =>
			updateAbsenceIoReasons({
				data: {
					reasons: Object.entries(draft).map(([reasonId, entry]) => ({
						reasonId,
						taskId: entry.taskId === SKIP ? null : entry.taskId,
						note: entry.note,
					})),
				},
			}),
		onSuccess: async () => {
			await refreshStatus();
			toast.success("Reason map saved");
		},
		onError: (error) => toast.error(error.message ?? "Could not save"),
	});

	const refresh = useMutation({
		mutationFn: () => refreshAbsenceIoReasons(),
		onSuccess: async () => {
			await refreshStatus();
			toast.success("Reasons read again");
		},
		onError: (error) => toast.error(error.message ?? "Could not read reasons"),
	});

	const set = (id: string, patch: Partial<Draft[string]>) =>
		setDraft((current) => ({
			...current,
			[id]: { ...(current[id] ?? { taskId: SKIP, note: "" }), ...patch },
		}));

	return (
		<div className="grid gap-3">
			<div className="flex items-center justify-between gap-3">
				<p className="text-sm text-muted-foreground">
					Choose the Farmer absence task for each absence.io reason. A reason
					set to Skip is not synced.
				</p>
				<Button
					variant="outline"
					size="sm"
					disabled={refresh.isPending}
					onClick={() => refresh.mutate()}
				>
					<ArrowsClockwiseIcon className="size-4" />
					Read reasons again
				</Button>
			</div>
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>absence.io reason</TableHead>
						<TableHead>Farmer task</TableHead>
						<TableHead>Note on each entry</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{reasons.map((reason) => (
						<ReasonRow
							key={reason.id}
							reason={reason}
							value={draft[reason.id] ?? { taskId: SKIP, note: "" }}
							items={items}
							onChange={(patch) => set(reason.id, patch)}
						/>
					))}
				</TableBody>
			</Table>
			<div>
				<Button disabled={save.isPending} onClick={() => save.mutate()}>
					{save.isPending ? "Saving…" : "Save reason map"}
				</Button>
			</div>
		</div>
	);
}

function ReasonRow({
	reason,
	value,
	items,
	onChange,
}: {
	reason: AbsenceIoReason;
	value: { taskId: string; note: string };
	items: { value: string; label: string }[];
	onChange: (patch: Partial<{ taskId: string; note: string }>) => void;
}) {
	return (
		<TableRow>
			<TableCell>
				<p className="font-medium">{reason.name}</p>
				{reason.countsAsWork && (
					<p className="text-xs text-muted-foreground">
						Counts as work in absence.io
					</p>
				)}
			</TableCell>
			<TableCell>
				<Select
					value={value.taskId}
					items={items}
					onValueChange={(next) => next && onChange({ taskId: next })}
				>
					<SelectTrigger className="w-full min-w-40 bg-card">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{items.map((item) => (
							<SelectItem key={item.value} value={item.value}>
								{item.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</TableCell>
			<TableCell>
				<Input
					value={value.note}
					maxLength={500}
					aria-label={`Note for ${reason.name}`}
					disabled={value.taskId === SKIP}
					onChange={(event) => onChange({ note: event.target.value })}
				/>
			</TableCell>
		</TableRow>
	);
}
