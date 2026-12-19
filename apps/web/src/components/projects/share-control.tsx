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

/** The share of one person for one month: a number from 0 to 100, or
 *  Flexible. It saves on blur and on the switch. A fixed share carries into
 *  later months. A flexible share is typed for each month. Remount it with a
 *  new `key` when the month or the saved row changes. */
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
	const [text, setText] = useState(
		row?.sharePct == null ? "" : String(row.sharePct),
	);
	const [flexible, setFlexible] = useState(row?.flexible ?? false);
	const key = { projectId, userId, month };

	const save = useMutation({
		mutationFn: (input: { sharePct: number | null; flexible: boolean }) =>
			setProjectShare({ data: { ...key, ...input } }),
		onSuccess: () => invalidateBudgets(queryClient, orgSlug),
		onError: (error) => toast.error(error.message ?? "Could not save"),
	});
	const clear = useMutation({
		mutationFn: () => clearProjectShare({ data: key }),
		onSuccess: async () => {
			await invalidateBudgets(queryClient, orgSlug);
			toast.success(`Share of ${name} cleared for this month`);
		},
		onError: (error) => toast.error(error.message ?? "Could not clear"),
	});

	const commit = (nextFlexible: boolean) => {
		const sharePct = parsePct(text);
		if (!nextFlexible && sharePct === null) return;
		if (
			sharePct === (row?.sharePct ?? null) &&
			nextFlexible === row?.flexible
		) {
			return;
		}
		save.mutate({ sharePct, flexible: nextFlexible });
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
					onBlur={() => commit(flexible)}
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
						setFlexible(next);
						commit(next);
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
