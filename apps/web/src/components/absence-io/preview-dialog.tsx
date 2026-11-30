import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "#/components/ui/button.tsx";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "#/components/ui/dialog.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table.tsx";
import { formatDateKeyLong, formatMonthKey } from "#/lib/format-date.ts";
import { previewAbsenceIo } from "#/server/absence-io.ts";

import type { AbsenceIoPreview, PersonName } from "./types.ts";

const ROW_LIMIT = 100;

type Result = Extract<AbsenceIoPreview, { ok: true }>;
type Line = { kind: string; userId: string; date: string };

const linesOf = (plan: Result["plan"]): Line[] => [
	...plan.add.map((e) => ({ kind: "Add", userId: e.userId, date: e.date })),
	...plan.change.map((e) => ({
		kind: "Change",
		userId: e.userId,
		date: e.date,
	})),
	...plan.remove.map((e) => ({
		kind: "Remove",
		userId: e.userId,
		date: e.date,
	})),
	...plan.replaceManual.map((e) => ({
		kind: "Replace manual entry",
		userId: e.userId,
		date: e.date,
	})),
];

/** The dry run: what a pass would write, and the history check. Writes nothing. */
export function PreviewButton({ personName }: { personName: PersonName }) {
	const [open, setOpen] = useState(false);
	const preview = useMutation({
		mutationFn: () => previewAbsenceIo(),
		onSuccess: () => setOpen(true),
	});
	return (
		<>
			<Button
				variant="outline"
				disabled={preview.isPending}
				onClick={() => preview.mutate()}
			>
				{preview.isPending ? "Reading absence.io…" : "Preview"}
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>Preview</DialogTitle>
					</DialogHeader>
					{preview.data && (
						<PreviewBody result={preview.data} personName={personName} />
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}

function PreviewBody({
	result,
	personName,
}: {
	result: AbsenceIoPreview;
	personName: PersonName;
}) {
	if (!result.ok) {
		return (
			<p role="alert" className="text-sm text-destructive">
				absence.io could not be read, so nothing is planned: {result.error}
			</p>
		);
	}
	const lines = linesOf(result.plan);
	const mismatches = (result.history ?? []).filter(
		(row) => row.absenceIoDays !== row.farmerDays,
	);
	return (
		<div className="grid max-h-[70vh] gap-5 overflow-y-auto text-sm">
			<section className="grid gap-2">
				<p className="font-medium">What a sync would write</p>
				{lines.length === 0 ? (
					<p className="text-muted-foreground">
						Nothing. Farmer already agrees.
					</p>
				) : (
					<Table bleed={false}>
						<TableHeader>
							<TableRow>
								<TableHead>Action</TableHead>
								<TableHead>Person</TableHead>
								<TableHead>Day</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{lines.slice(0, ROW_LIMIT).map((line) => (
								<TableRow key={`${line.kind}|${line.userId}|${line.date}`}>
									<TableCell>{line.kind}</TableCell>
									<TableCell>{personName(line.userId)}</TableCell>
									<TableCell>{formatDateKeyLong(line.date)}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
				{lines.length > ROW_LIMIT && (
					<p className="text-muted-foreground">
						and {lines.length - ROW_LIMIT} more
					</p>
				)}
			</section>
			<section className="grid gap-2">
				<p className="font-medium">History check</p>
				<p className="text-muted-foreground">
					Absence days before the sync start, in absence.io and in Farmer. Only
					differences are listed.
				</p>
				{mismatches.length === 0 ? (
					<p className="text-muted-foreground">No differences.</p>
				) : (
					<Table bleed={false}>
						<TableHeader>
							<TableRow>
								<TableHead>Person</TableHead>
								<TableHead>Month</TableHead>
								<TableHead>Days in absence.io</TableHead>
								<TableHead>Days in Farmer</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{mismatches.map((row) => (
								<TableRow key={`${row.userId}|${row.month}`}>
									<TableCell>{personName(row.userId)}</TableCell>
									<TableCell>{formatMonthKey(row.month)}</TableCell>
									<TableCell>{row.absenceIoDays}</TableCell>
									<TableCell>{row.farmerDays}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</section>
		</div>
	);
}
