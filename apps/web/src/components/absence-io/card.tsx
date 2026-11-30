import { CalendarCheckIcon } from "@phosphor-icons/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "#/components/ui/alert-dialog.tsx";
import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import { Input } from "#/components/ui/input.tsx";
import { Label } from "#/components/ui/label.tsx";
import { PageSection, SettingRow } from "#/components/ui/page-header.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { absenceIoStatusQuery } from "#/queries/absence-io.ts";
import { queryKeys } from "#/queries/keys.ts";
import { membersQuery } from "#/queries/members.ts";
import {
	connectAbsenceIo,
	disconnectAbsenceIo,
	syncAbsenceIoNow,
} from "#/server/absence-io.ts";

import { PreviewButton } from "./preview-dialog.tsx";
import { ReasonMap } from "./reason-map.tsx";
import { SettingsRows } from "./settings-rows.tsx";
import { StatusPanel } from "./status-panel.tsx";
import type { AbsenceIoStatus, PersonName } from "./types.ts";

/** Workspace, Integrations: the absence.io connection. Admins only, and
 *  mounted only for them, because the status query is admin-gated. */
export function AbsenceIoCard() {
	const orgSlug = useOrgSlug();
	const { data: status, isPending } = useQuery(absenceIoStatusQuery(orgSlug));
	const { data: roster } = useQuery(membersQuery(orgSlug));
	const names = new Map(
		roster?.members.map((m) => [m.userId, m.user.name || m.user.email]),
	);
	const personName: PersonName = (userId) =>
		names.get(userId) ?? "Unknown person";

	return (
		<PageSection>
			<SettingRow
				icon={<CalendarCheckIcon className="size-5" />}
				title="absence.io"
				badge={
					<span className="flex gap-1.5">
						<Badge variant="outline">Beta</Badge>
						{status && <Badge variant="secondary">Connected</Badge>}
					</span>
				}
				description="Reads approved vacation and sick leave from absence.io and books it as time off. Farmer never writes to absence.io."
				action={status ? <DisconnectButton /> : undefined}
			/>
			{status ? (
				<ConnectedBody status={status} personName={personName} />
			) : (
				!isPending && <ConnectForm />
			)}
		</PageSection>
	);
}

function useInvalidateAbsenceIo() {
	const orgSlug = useOrgSlug();
	const queryClient = useQueryClient();
	return () =>
		Promise.all([
			queryClient.invalidateQueries({
				queryKey: [...queryKeys(orgSlug).absenceIo],
			}),
			queryClient.invalidateQueries({
				queryKey: [...queryKeys(orgSlug).holidays],
			}),
			queryClient.invalidateQueries({
				queryKey: [...queryKeys(orgSlug).timeEntries],
			}),
		]);
}

function ConnectForm() {
	const invalidate = useInvalidateAbsenceIo();
	const [keyId, setKeyId] = useState("");
	const [key, setKey] = useState("");
	const connect = useMutation({
		mutationFn: () => connectAbsenceIo({ data: { keyId, key } }),
		onSuccess: async () => {
			setKey("");
			await invalidate();
			toast.success("absence.io connected. Choose what each reason books.");
		},
		onError: (error) => toast.error(error.message ?? "Could not connect"),
	});
	return (
		<form
			className="mt-4 grid max-w-md gap-3"
			onSubmit={(event) => {
				event.preventDefault();
				connect.mutate();
			}}
		>
			<div className="grid gap-1.5">
				<Label htmlFor="absence-io-key-id">API key id</Label>
				<Input
					id="absence-io-key-id"
					value={keyId}
					autoComplete="off"
					onChange={(event) => setKeyId(event.target.value)}
				/>
			</div>
			<div className="grid gap-1.5">
				<Label htmlFor="absence-io-key">API key</Label>
				<Input
					id="absence-io-key"
					type="password"
					value={key}
					autoComplete="off"
					onChange={(event) => setKey(event.target.value)}
				/>
			</div>
			<div>
				<Button
					type="submit"
					disabled={!keyId.trim() || !key.trim() || connect.isPending}
				>
					{connect.isPending ? "Checking the key…" : "Connect"}
				</Button>
			</div>
		</form>
	);
}

function DisconnectButton() {
	const invalidate = useInvalidateAbsenceIo();
	const disconnect = useMutation({
		mutationFn: () => disconnectAbsenceIo(),
		onSuccess: async () => {
			await invalidate();
			toast.success("absence.io disconnected");
		},
		onError: (error) => toast.error(error.message ?? "Could not disconnect"),
	});
	return (
		<AlertDialog>
			<AlertDialogTrigger
				render={
					<Button
						variant="outline"
						className="hover:text-destructive"
						disabled={disconnect.isPending}
					>
						Disconnect
					</Button>
				}
			/>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Disconnect absence.io</AlertDialogTitle>
					<AlertDialogDescription>
						The sync stops. Entries it already booked stay as normal entries,
						and people can edit or delete them again.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => disconnect.mutate()}
					>
						Disconnect
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function ConnectedBody({
	status,
	personName,
}: {
	status: AbsenceIoStatus;
	personName: PersonName;
}) {
	// Re-read the draft from the server after a save or a refresh.
	const mapSignature = JSON.stringify(status.reasons);
	return (
		<div className="mt-4 grid gap-6">
			<p className="text-sm text-muted-foreground">Key {status.keyHint}</p>
			<ReasonMap key={mapSignature} reasons={status.reasons} />
			<SettingsRows status={status} />
			<StatusPanel status={status} personName={personName} />
			<div className="flex flex-wrap gap-2">
				<SyncNowButton status={status} />
				<PreviewButton personName={personName} />
			</div>
		</div>
	);
}

/** "Sync now". After the mass-removal guard stopped a pass, it asks first and
 *  sends the confirmation. */
function SyncNowButton({ status }: { status: AbsenceIoStatus }) {
	const invalidate = useInvalidateAbsenceIo();
	const sync = useMutation({
		mutationFn: (confirm: boolean) => syncAbsenceIoNow({ data: { confirm } }),
		onSuccess: async (result) => {
			await invalidate();
			if (result.ok) toast.success("Sync finished");
			else toast.error(result.error);
		},
		onError: (error) => toast.error(error.message ?? "Could not sync"),
	});
	const label = sync.isPending ? "Syncing…" : "Sync now";
	if (!status.needsConfirm) {
		return (
			<Button disabled={sync.isPending} onClick={() => sync.mutate(false)}>
				{label}
			</Button>
		);
	}
	return (
		<AlertDialog>
			<AlertDialogTrigger
				render={<Button disabled={sync.isPending}>{label}</Button>}
			/>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Confirm the sync</AlertDialogTitle>
					<AlertDialogDescription>
						The last sync stopped before it removed{" "}
						{status.pendingRemoval?.removing ?? "many"} of{" "}
						{status.pendingRemoval?.of ?? "the"} synced days. Run it only if
						absence.io is right and the entries should go.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						variant="destructive"
						onClick={() => sync.mutate(true)}
					>
						Sync and remove
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
