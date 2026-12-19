import { formatReportHours } from "@farmer/core/lib/report-format";
import { matchesSearch } from "@farmer/core/lib/search";
import type { ProjectRoleValue } from "@farmer/core/schema";
import { XIcon } from "@phosphor-icons/react";
import {
	useMutation,
	useQuery,
	useQueryClient,
	useSuspenseQuery,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PersonAvatar } from "#/components/person-avatar.tsx";
import {
	type ShareRow,
	ShareControl,
} from "#/components/projects/share-control.tsx";
import {
	byNumber,
	byText,
	type Sort,
	SortHead,
	toggleSort,
} from "#/components/reports/shared.tsx";
import { ListLoadingSkeleton } from "#/components/states/loading-skeleton.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
	Combobox,
	ComboboxCollection,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxItem,
	ComboboxList,
	ComboboxTrigger,
	ComboboxValue,
} from "#/components/ui/combobox.tsx";
import { Input } from "#/components/ui/input.tsx";
import { SettingList, SettingRow } from "#/components/ui/page-header.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select.tsx";
import { Switch } from "#/components/ui/switch.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "#/components/ui/table.tsx";
import { useToday } from "#/hooks/use-today.ts";
import { budgetHours, type ShareLineLike } from "#/lib/budget.ts";
import { formatDateKeyLong } from "#/lib/format-date.ts";
import {
	canActOnProjectRole,
	projectPageAccess,
} from "#/lib/project-access.ts";
import { cn } from "#/lib/utils.ts";
import {
	assignableMembersQuery,
	myProjectsQuery,
	projectMembersQuery,
	projectQuery,
	projectsQuery,
	projectShareLinesQuery,
	projectShareRowsQuery,
} from "#/queries/projects.ts";
import {
	assignProjectMember,
	removeProjectMember,
	updateProject,
} from "#/server/projects.ts";

// A project's team: who is on it and at what role, with what each of them
// ever logged here. Roles change in place and save at once; adding and
// removing confirm with an Undo. It replaced a draft-and-Save panel — a
// roster is a list of separate facts, and each one is its own small action.
//
// Team Lead and up (`canManageProjectMembers`). A Team Lead here holds the
// project as a PM does.

const ROLES: { value: ProjectRoleValue; label: string; hint: string }[] = [
	{ value: "member", label: "Member", hint: "Logs time on the project" },
	{
		value: "team_lead",
		label: "Team Lead",
		hint: "Holds the project as a PM does",
	},
	{ value: "pm", label: "PM", hint: "Manages the project and its team" },
];

export const Route = createFileRoute("/$orgSlug/projects/$projectId/team")({
	loader: ({ context, params }) =>
		context.queryClient.ensureQueryData(
			projectQuery(params.orgSlug, params.projectId),
		),
	pendingComponent: ListLoadingSkeleton,
	component: TeamPage,
});

type Person = { value: string; label: string; email: string };

// Alphabetical by default; All-time hours and Last entry start biggest and
// most recent first. A date key sorts as text, and a person who never logged
// here has no last entry, so they sit at the bottom of the recent-first order.
type SortKey = "name" | "hours" | "last";
type RosterRow = {
	name: string;
	allTimeSeconds: number;
	lastEntry: string | null;
};
const COMPARE = {
	name: byText((m: RosterRow) => m.name),
	hours: byNumber((m: RosterRow) => m.allTimeSeconds),
	last: byText((m: RosterRow) => m.lastEntry),
} satisfies Record<SortKey, (a: RosterRow, b: RosterRow) => number>;

function TeamPage() {
	const { organization, role } = Route.useRouteContext();
	const { projectId } = Route.useParams();
	const orgSlug = organization.slug;
	const isAdmin = role === "owner" || role === "admin";
	const { data: project } = useSuspenseQuery(projectQuery(orgSlug, projectId));
	const access = projectPageAccess(isAdmin, project.myRole);
	const today = useToday(organization.timezone);

	if (!access.canManageTeam) {
		return (
			<p className="max-w-[62ch] text-base text-muted-foreground">
				The team is managed by the project's team leads and PMs.
			</p>
		);
	}

	return (
		<>
			<p className="mb-5 max-w-[62ch] text-sm text-muted-foreground">
				A Team Lead here runs the project as a PM does.
			</p>
			<OpenToOrg
				orgSlug={orgSlug}
				projectId={projectId}
				open={project.openToOrg}
				canChange={access.canManageSettings}
			/>
			<Roster
				orgSlug={orgSlug}
				projectId={projectId}
				isAdmin={isAdmin}
				heldRole={project.myRole}
				shares={
					project.budgetByPerson && access.canManageSettings
						? { thisMonth: today.slice(0, 7) }
						: null
				}
			/>
		</>
	);
}

/** Whether everyone in the organization may log time here without being on
 *  the team — the org's Internal project, which a new hire should not wait to
 *  be added to. It grants Member rank only, so the roster below still decides
 *  who runs the project. PM and Admin change it (`canManageProject`); a Team
 *  Lead sees it. */
function OpenToOrg({
	orgSlug,
	projectId,
	open,
	canChange,
}: {
	orgSlug: string;
	projectId: string;
	open: boolean;
	canChange: boolean;
}) {
	const queryClient = useQueryClient();
	const toggle = useMutation({
		mutationFn: (openToOrg: boolean) =>
			updateProject({ data: { projectId, openToOrg } }),
		onSuccess: async (_saved, openToOrg) => {
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: projectQuery(orgSlug, projectId).queryKey,
				}),
				queryClient.invalidateQueries({
					queryKey: projectsQuery(orgSlug).queryKey,
				}),
				queryClient.invalidateQueries({
					queryKey: myProjectsQuery(orgSlug).queryKey,
				}),
			]);
			toast.success(
				openToOrg
					? "Everyone in the organization can log time here"
					: "Only the team can log time here",
			);
		},
		onError: (error) => toast.error(error.message ?? "Could not save"),
	});
	// No bleed: this list is capped at `max-w-2xl`, and a bleed resolves against
	// its parent — the rules would overhang the cap rather than reach the island.
	return (
		<SettingList bleed={false} className="mb-6 max-w-2xl">
			<SettingRow
				title="Open to everyone"
				description={
					canChange
						? "Everyone in the organization can log time here, on the team or not. Nobody gains a role from it."
						: "Everyone in the organization can log time here, on the team or not. The project's PMs change this."
				}
				action={
					<Switch
						aria-label="Open to everyone"
						checked={open}
						onCheckedChange={(value) => toggle.mutate(value)}
						disabled={!canChange || toggle.isPending}
					/>
				}
			/>
		</SettingList>
	);
}

/** The chosen month of the shares (yyyy-MM) and the shares of that month.
 *  `thisMonth` is null when the roster shows no shares. */
function useShareRows(
	orgSlug: string,
	projectId: string,
	thisMonth: string | null,
) {
	const [shareMonth, setShareMonth] = useState(thisMonth ?? "");
	const monthStart = `${shareMonth}-01`;
	const enabled = thisMonth !== null && shareMonth !== "";
	const { data: shareRows } = useQuery({
		...projectShareRowsQuery(orgSlug, projectId, monthStart),
		enabled,
	});
	const { data: shareLines } = useQuery({
		...projectShareLinesQuery(orgSlug, projectId, monthStart),
		enabled,
	});
	return { shareMonth, setShareMonth, monthStart, shareRows, shareLines };
}

function Roster({
	orgSlug,
	projectId,
	isAdmin,
	heldRole,
	shares,
}: {
	orgSlug: string;
	projectId: string;
	isAdmin: boolean;
	heldRole: ProjectRoleValue | null;
	/** Set when the project has budget lines for each person and the caller may
	 *  set them. `thisMonth` is yyyy-MM. */
	shares: { thisMonth: string } | null;
}) {
	const queryClient = useQueryClient();
	const { shareMonth, setShareMonth, monthStart, shareRows, shareLines } =
		useShareRows(orgSlug, projectId, shares?.thisMonth ?? null);
	const { data: members } = useSuspenseQuery(
		projectMembersQuery(orgSlug, projectId),
	);
	const { data: assignable } = useSuspenseQuery(
		assignableMembersQuery(orgSlug, projectId),
	);
	const [sort, setSort] = useState<Sort<SortKey>>({ key: "name", dir: 1 });
	const onSort = (key: SortKey, numeric: boolean) =>
		setSort((current) => toggleSort(current, key, numeric));
	const onTeam = members
		.filter((m) => m.active)
		.sort(
			(a, b) =>
				COMPARE[sort.key](a, b) * sort.dir ||
				a.name.localeCompare(b.name, "hr"),
		);
	const onTeamIds = new Set(onTeam.map((m) => m.userId));
	const free: Person[] = assignable
		.filter((p) => !onTeamIds.has(p.userId))
		.map((p) => ({ value: p.userId, label: p.name, email: p.email }));

	// The ceiling `projects.service.ts` enforces on assignMember/removeMember:
	// never above the caller's own held rank. A Team Lead is offered Member and
	// Team Lead here, never PM; a PM (or Admin) is offered all three. Per-row,
	// the same ceiling decides whether THIS person may be touched at all — a
	// Team Lead cannot re-rank or remove a PM, or another Team Lead who reads
	// as PM through the people list.
	const assignableRoles = ROLES.filter((r) =>
		canActOnProjectRole(isAdmin, heldRole, r.value),
	);
	const canManageRow = (m: { role: ProjectRoleValue }) =>
		canActOnProjectRole(isAdmin, heldRole, m.role);

	const refresh = () =>
		Promise.all([
			queryClient.invalidateQueries({
				queryKey: projectMembersQuery(orgSlug, projectId).queryKey,
			}),
			queryClient.invalidateQueries({
				queryKey: assignableMembersQuery(orgSlug, projectId).queryKey,
			}),
			queryClient.invalidateQueries({
				queryKey: projectQuery(orgSlug, projectId).queryKey,
			}),
			queryClient.invalidateQueries({
				queryKey: projectsQuery(orgSlug).queryKey,
			}),
		]);

	// One mutation for every change: an assignment is an upsert, so "set the
	// role", "add" and "undo a removal" are the same call, and a removal is its
	// opposite. The toast's Undo is the reverse call with the old values.
	const assign = useMutation({
		mutationFn: (input: { userId: string; role: ProjectRoleValue }) =>
			assignProjectMember({ data: { projectId, ...input } }),
		onSuccess: refresh,
		onError: (error) => toast.error(error.message ?? "Could not save"),
	});
	const remove = useMutation({
		mutationFn: (input: { userId: string }) =>
			removeProjectMember({ data: { projectId, userId: input.userId } }),
		onSuccess: refresh,
		onError: (error) => toast.error(error.message ?? "Could not remove"),
	});
	const undoable = (message: string, undo: () => void) =>
		toast.success(message, { action: { label: "Undo", onClick: undo } });

	const setRole = (m: (typeof onTeam)[number], next: ProjectRoleValue) => {
		if (next === m.role) return;
		assign.mutate(
			{ userId: m.userId, role: next },
			{
				onSuccess: () =>
					undoable(
						`${m.name} is now ${ROLES.find((r) => r.value === next)?.label}`,
						() => assign.mutate({ userId: m.userId, role: m.role }),
					),
			},
		);
	};
	const removePerson = (m: (typeof onTeam)[number]) =>
		remove.mutate(
			{ userId: m.userId },
			{
				onSuccess: () =>
					undoable(`${m.name} removed from the team`, () =>
						assign.mutate({ userId: m.userId, role: m.role }),
					),
			},
		);
	const addPerson = (p: Person) =>
		assign.mutate(
			{ userId: p.value, role: "member" },
			{
				onSuccess: () =>
					undoable(`${p.label} added as Member`, () =>
						remove.mutate({ userId: p.value }),
					),
			},
		);

	return (
		<>
			{shares && (
				<div className="mb-3 flex items-center gap-3 text-sm">
					<span className="text-muted-foreground">Shares for</span>
					<Input
						type="month"
						aria-label="Month of the shares"
						className="w-40"
						value={shareMonth}
						onChange={(event) => {
							if (event.target.value) setShareMonth(event.target.value);
						}}
					/>
				</div>
			)}
			<Table>
				<TableHeader>
					<TableRow>
						<SortHead
							label="Person"
							sortKey="name"
							sort={sort}
							onSort={onSort}
						/>
						<TableHead>Role</TableHead>
						{shares && <TableHead>Share</TableHead>}
						<SortHead
							label="All-time hours"
							sortKey="hours"
							numeric
							sort={sort}
							onSort={onSort}
							className="text-right"
						/>
						<SortHead
							label="Last entry"
							sortKey="last"
							numeric
							sort={sort}
							onSort={onSort}
						/>
						<TableHead className="w-10" />
					</TableRow>
				</TableHeader>
				<TableBody>
					{onTeam.length === 0 ? (
						<TableRow>
							<TableCell
								colSpan={shares ? 6 : 5}
								className="py-8 text-muted-foreground"
							>
								Nobody is on this project yet.
							</TableCell>
						</TableRow>
					) : (
						onTeam.map((m) => {
							const manageable = canManageRow(m);
							// A disabled row still needs its current role in `items`, or
							// the Base UI trigger shows the raw value instead of the
							// resolved label — a PM's row read as "pm" once a Team Lead's
							// options no longer included it.
							const rowRoles = manageable ? assignableRoles : ROLES;
							return (
								<TableRow key={m.userId}>
									<TableCell>
										<span className="flex items-center gap-3">
											<PersonAvatar userId={m.userId} name={m.name} />
											<span className="min-w-0">
												<span className="block font-medium">{m.name}</span>
												<span className="block truncate text-xs text-muted-foreground">
													{m.email}
												</span>
											</span>
										</span>
									</TableCell>
									<TableCell>
										<Select
											items={rowRoles.map((r) => ({
												value: r.value,
												label: r.label,
											}))}
											value={m.role}
											disabled={!manageable}
											onValueChange={(next: string | null) => {
												const picked = rowRoles.find((r) => r.value === next);
												if (picked) setRole(m, picked.value);
											}}
										>
											<SelectTrigger
												className="w-32"
												aria-label={`Role of ${m.name}`}
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{rowRoles.map((r) => (
													<SelectItem key={r.value} value={r.value}>
														{r.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<span className="mt-1 block text-xs text-muted-foreground">
											{ROLES.find((r) => r.value === m.role)?.hint}
										</span>
									</TableCell>
									{shares && (
										<ShareCell
											orgSlug={orgSlug}
											projectId={projectId}
											person={m}
											month={monthStart}
											rows={shareRows}
											line={shareLines?.lines.find(
												(l) => l.userId === m.userId,
											)}
										/>
									)}
									<TableCell className="mono text-right text-muted-foreground">
										{formatReportHours(m.allTimeSeconds)}
									</TableCell>
									<TableCell className="text-muted-foreground">
										{m.lastEntry ? formatDateKeyLong(m.lastEntry) : "—"}
									</TableCell>
									<TableCell className="text-right">
										{manageable && (
											<Button
												variant="ghost"
												size="icon-sm"
												className="hover:text-destructive"
												aria-label={`Remove ${m.name} from the project`}
												disabled={remove.isPending}
												onClick={() => removePerson(m)}
											>
												<XIcon weight="regular" />
											</Button>
										)}
									</TableCell>
								</TableRow>
							);
						})
					)}
				</TableBody>
			</Table>

			<div className="mt-4 flex flex-wrap items-center gap-3">
				<AddPerson
					people={free}
					onPick={addPerson}
					pending={assign.isPending}
				/>
				<span className="text-sm text-muted-foreground">
					Added as Member; change the role after.
				</span>
			</div>
			<p className="mt-4 max-w-[72ch] text-sm text-muted-foreground">
				Their history stays. They cannot log more time.
			</p>
		</>
	);
}

/** The share of one person for the chosen month. */
function ShareCell({
	orgSlug,
	projectId,
	person,
	month,
	rows,
	line,
}: {
	orgSlug: string;
	projectId: string;
	person: { userId: string; name: string };
	/** yyyy-MM-01 */
	month: string;
	/** Undefined while the rows load. */
	rows: (ShareRow & { userId: string })[] | undefined;
	/** The agreed and tracked hours of the month, when the person has a share. */
	line: ShareLineLike | undefined;
}) {
	if (!rows) {
		return (
			<TableCell className="text-muted-foreground">Loading shares</TableCell>
		);
	}
	const row = rows.find((r) => r.userId === person.userId);
	return (
		<TableCell>
			<ShareControl
				key={`${person.userId}|${month}|${row?.sharePct}|${row?.flexible}|${row?.own}`}
				orgSlug={orgSlug}
				projectId={projectId}
				userId={person.userId}
				name={person.name}
				month={month}
				row={row}
			/>
			{line?.agreedSeconds != null && (
				<p
					className={cn(
						"mt-1 text-xs",
						line.trackedSeconds > line.agreedSeconds
							? "text-bad"
							: "text-muted-foreground",
					)}
				>
					{budgetHours(line.trackedSeconds)} of{" "}
					{budgetHours(line.agreedSeconds)} h tracked
				</p>
			)}
		</TableCell>
	);
}

/** The searchable list of people not yet on the team. Nothing is chosen for
 *  long: picking adds the person and the box empties. */
function AddPerson({
	people,
	onPick,
	pending,
}: {
	people: Person[];
	onPick: (p: Person) => void;
	pending: boolean;
}) {
	const [query, setQuery] = useState("");
	const filtered = useMemo(
		() =>
			query.trim() === ""
				? people
				: people.filter((p) => matchesSearch(query, [p.label, p.email])),
		[people, query],
	);
	return (
		<Combobox
			items={people}
			filteredItems={filtered}
			value={null}
			onValueChange={(item: Person | null) => {
				if (item) onPick(item);
			}}
			isItemEqualToValue={(a: Person, b: Person) => a.value === b.value}
			itemToStringLabel={(item: Person) => item.label}
			inputValue={query}
			onInputValueChange={setQuery}
			onOpenChange={(open) => {
				if (!open) setQuery("");
			}}
			autoHighlight
			disabled={pending || people.length === 0}
		>
			<ComboboxTrigger className="w-56" aria-label="Add a person">
				<ComboboxValue>
					{() =>
						people.length === 0 ? "Everyone is on the team" : "Add a person…"
					}
				</ComboboxValue>
			</ComboboxTrigger>
			<ComboboxContent searchPlaceholder="Search people…">
				<ComboboxEmpty>Nobody matches.</ComboboxEmpty>
				<ComboboxList>
					<ComboboxCollection>
						{(item: Person) => (
							<ComboboxItem key={item.value} value={item}>
								<PersonAvatar userId={item.value} name={item.label} size="sm" />
								<span className="truncate">{item.label}</span>
								<span className="shrink-0 text-xs text-muted-foreground">
									{item.email}
								</span>
							</ComboboxItem>
						)}
					</ComboboxCollection>
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}
