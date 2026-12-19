import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Switch } from "#/components/ui/switch.tsx";
import { invalidateBudgets } from "#/queries/projects.ts";
import { clearProjectShare, setProjectShare } from "#/server/projects.ts";

export type ShareRow = {
	sharePct: number | null;
	flexible: boolean;
	/** The row of this very month exists, so it can be cleared. */
	own: boolean;
};

const parsePct = (text: string): number | null => {
	if (!/^\d{1,3}$/.test(text.trim())) return null;
	const value = Number(text);
	return value <= 100 ? value : null;
};

const textOf = (row: ShareRow | undefined) =>
	row?.sharePct == null ? "" : String(row.sharePct);

/** One person's share for one month. Saves on blur and on the switch. Key it by person and month: a saved row syncs from `row` without a remount, so the focus stays. */
export function ShareControl({
	orgSlug,
	projectId,
	userId,
	name,
	month,
	row,
}: {
	orgSlug: string;
	projectId: string;
	userId: string;
	name: string;
	/** yyyy-MM-01 */
	month: string;
	row: ShareRow | undefined;
}) {
	const queryClient = useQueryClient();
	const [text, setText] = useState(textOf(row));
	const [flexible, setFlexible] = useState(row?.flexible ?? false);
	// Take the stored row again when it changes (a save, a clear, a refetch).
	const stored = `${textOf(row)}|${row?.flexible ?? false}`;
	const [seen, setSeen] = useState(stored);
	if (seen !== stored) {
		setSeen(stored);
		setText(textOf(row));
		setFlexible(row?.flexible ?? false);
	}
	const key = { projectId, userId, month };

	const save = useMutation({
		mutationFn: (input: { sharePct: number | null; flexible: boolean }) =>
			setProjectShare({ data: { ...key, ...input } }),
		onSuccess: () => invalidateBudgets(queryClient, orgSlug),
		onError: (error) => {
			toast.error(error.message ?? "Could not save");
			setText(textOf(row));
			setFlexible(row?.flexible ?? false);
		},
	});
	const clear = useMutation({
		mutationFn: () => clearProjectShare({ data: key }),
		onSuccess: async () => {
			await invalidateBudgets(queryClient, orgSlug);
			toast.success(`Share of ${name} cleared for this month`);
		},
		onError: (error) => toast.error(error.message ?? "Could not clear"),
	});

	// False when nothing could be saved: the caller puts the control back.
	const commit = (nextFlexible: boolean): boolean => {
		const sharePct = parsePct(text);
		if (!nextFlexible && sharePct === null) return false;
		if (
			sharePct === (row?.sharePct ?? null) &&
			nextFlexible === (row?.flexible ?? false)
		) {
			return true;
		}
		save.mutate({ sharePct, flexible: nextFlexible });
		return true;
	};

	const onBlur = () => {
		if (!flexible && text.trim() === "") {
			// An emptied box clears this month's row, or else shows the stored value.
			if (row?.own) clear.mutate();
			else setText(textOf(row));
			return;
		}
		commit(flexible);
	};

	const invalid = text.trim() !== "" && parsePct(text) === null;
	return (
		<div className="flex flex-wrap items-center gap-3">
			<span className="flex items-center gap-1.5">
				<Input
					className="w-20 text-right"
					inputMode="numeric"
					aria-label={`Share of ${name}, percent`}
					aria-invalid={invalid}
					placeholder={flexible ? "Not set" : "0-100"}
					value={text}
					onChange={(event) => setText(event.target.value)}
					onBlur={onBlur}
					onKeyDown={(event) => {
						if (event.key === "Enter") event.currentTarget.blur();
					}}
				/>
				<span aria-hidden className="text-sm text-muted-foreground">
					%
				</span>
			</span>
			<span className="flex items-center gap-2 text-sm text-muted-foreground">
				<Switch
					aria-label={`Flexible share for ${name}`}
					checked={flexible}
					onCheckedChange={(next) => {
						// No number: the switch goes back, nothing is saved.
						setFlexible(commit(next) ? next : !next);
					}}
				/>
				Flexible
			</span>
			{row?.own && (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={clear.isPending}
					onClick={() => clear.mutate()}
				>
					Clear month
				</Button>
			)}
		</div>
	);
}
