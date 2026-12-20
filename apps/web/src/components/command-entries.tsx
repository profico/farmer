import {
	BuildingsIcon,
	ChatCircleDotsIcon,
	MoonIcon,
	SignOutIcon,
	SquaresFourIcon,
	SunIcon,
	TagIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";

import {
	type EntryList,
	useExtraEntries,
} from "#/components/command-extra-entries.tsx";
import { PersonAvatar } from "#/components/person-avatar.tsx";
import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { TABS } from "#/components/reports/search.ts";
import { settingsSubNavItems } from "#/components/settings-nav.tsx";
import type { CommandEntry } from "#/lib/command-bar.ts";
import {
	ASSISTANT_ITEM,
	AUDIT_LOG_ITEM,
	type NavItem,
	type OrgRoutePath,
	REPORTS_ITEM,
	SETTINGS_ITEM,
	WORK_ITEMS,
} from "#/lib/nav-items.ts";
import { projectPageAccess } from "#/lib/project-access.ts";
import { useTheme } from "#/lib/theme.ts";
import { useSignOut } from "#/lib/use-sign-out.ts";
import { myAccessQuery } from "#/queries/access.ts";
import { conversationsQuery } from "#/queries/assistant.ts";
import { clientsQuery } from "#/queries/clients.ts";
import { directoryQuery } from "#/queries/members.ts";
import { projectsQuery } from "#/queries/projects.ts";
import { selectableTasksQuery } from "#/queries/tasks.ts";

export type Audience = {
	orgSlug: string;
	userId: string;
	isAdmin: boolean;
	isPlatformAdmin: boolean;
	assistantAvailable: boolean;
	singleOrg: boolean;
};

export type Entry = CommandEntry & {
	label: string;
	detail?: string | null;
	hint?: string | null;
	icon: ReactNode;
	run: () => void;
};

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

// Every row must pass the same guard as the page it opens (see
// docs/domains/command-bar.md). Words that find a page by what lives on it,
// not by its name:
const PAGE_KEYWORDS = new Map<OrgRoutePath, string[]>([
	[
		"/$orgSlug/settings/preferences",
		[
			"api tokens",
			"display",
			"theme",
			"notifications",
			"your tasks",
			"password",
		],
	],
	["/$orgSlug/settings/tasks", ["absence types", "task groups"]],
	["/$orgSlug/settings/integrations", ["github", "google calendar", "slack"]],
]);

// A shortcut that only opens the page where the thing is done, so the label
// says so. `create` rows need the right to create projects.
const PAGE_ACTIONS: {
	label: string;
	to: OrgRoutePath;
	keywords: string[];
	create?: boolean;
}[] = [
	{
		label: "Go to Time to log time",
		to: "/$orgSlug/time",
		keywords: ["log time", "add", "entry"],
	},
	{
		label: "Go to Projects to create a project",
		to: "/$orgSlug/projects",
		keywords: ["new project", "create"],
		create: true,
	},
	{
		label: "Go to Clients to add a client",
		to: "/$orgSlug/settings/clients",
		keywords: ["new client", "create"],
		create: true,
	},
	{
		label: "Go to People to invite a member",
		to: "/$orgSlug/settings/members",
		keywords: ["invite", "people", "add"],
	},
	{
		label: "Go to Preferences to create an API token",
		to: "/$orgSlug/settings/preferences",
		keywords: ["new api token", "create", "key"],
	},
	{
		label: "Go to Webhooks to add an endpoint",
		to: "/$orgSlug/settings/webhooks",
		keywords: ["new webhook", "create"],
	},
];

type Run = (action: () => Promise<void>) => () => void;
type Navigate = ReturnType<typeof useNavigate>;

function pageList(
	{ isAdmin, isPlatformAdmin, assistantAvailable }: Audience,
	canManageClients: boolean,
): NavItem[] {
	return [
		...WORK_ITEMS,
		REPORTS_ITEM,
		...(isAdmin ? [AUDIT_LOG_ITEM] : []),
		...(assistantAvailable ? [ASSISTANT_ITEM] : []),
		SETTINGS_ITEM,
		...settingsSubNavItems({ isAdmin, canManageClients, isPlatformAdmin }),
	];
}

function pageEntries(
	pages: NavItem[],
	canCreate: boolean,
	orgSlug: string,
	navigate: Navigate,
	run: Run,
): Entry[] {
	const toPage = (to: OrgRoutePath) =>
		run(() => navigate({ to, params: { orgSlug } }));
	const reportTabs = TABS.map((tab): Entry => ({
		id: `report:${tab.id}`,
		group: "Pages",
		fields: [`Reports ${tab.label}`, tab.id],
		label: `Reports: ${tab.label}`,
		icon: <REPORTS_ITEM.icon className={ICON_CLASS} />,
		run: run(() =>
			navigate({
				to: "/$orgSlug/reports",
				params: { orgSlug },
				search: { tab: tab.id },
			}),
		),
	}));
	const actions = PAGE_ACTIONS.filter(
		(a) => pages.some((p) => p.to === a.to) && (!a.create || canCreate),
	).map((a): Entry => ({
		id: `action:${a.to}`,
		group: "Actions",
		fields: [a.label],
		keywords: a.keywords,
		label: a.label,
		icon: <SquaresFourIcon className={ICON_CLASS} />,
		run: toPage(a.to),
	}));
	const items = pages.map((item): Entry => ({
		id: `page:${item.to}`,
		group: "Pages",
		fields: [item.label],
		keywords: PAGE_KEYWORDS.get(item.to),
		label: item.label,
		icon: <item.icon className={ICON_CLASS} />,
		run: toPage(item.to),
	}));
	return [...items, ...reportTabs, ...actions];
}

type ProjectRow = NonNullable<
	ReturnType<typeof useProjectRows>["data"]
>[number];

/** The pages of a project this reader may open, as the page itself decides. */
function pagesOf(
	project: ProjectRow,
	isAdmin: boolean,
	orgSlug: string,
	navigate: Navigate,
) {
	const access = projectPageAccess(isAdmin, project.myRole);
	const params = { orgSlug, projectId: project.id };
	return [
		{
			label: "Overview",
			show: access.canView,
			go: () => navigate({ to: "/$orgSlug/projects/$projectId", params }),
		},
		{
			label: "Team",
			show: access.canManageTeam,
			go: () => navigate({ to: "/$orgSlug/projects/$projectId/team", params }),
		},
		{
			label: "Settings",
			show: access.canManageSettings,
			go: () =>
				navigate({ to: "/$orgSlug/projects/$projectId/settings", params }),
		},
	].filter((page) => page.show);
}

function projectEntries(
	rows: ProjectRow[],
	{ orgSlug, isAdmin }: Audience,
	navigate: Navigate,
	run: Run,
): Entry[] {
	return rows.flatMap((p) => {
		const pages = pagesOf(p, isAdmin, orgSlug, navigate);
		const overview = pages.find((page) => page.label === "Overview");
		if (!overview) return [];
		const archived = p.status === "archived";
		const icon = <ProjectIcon icon={p.icon} name={p.name} size="sm" />;
		const project: Entry = {
			id: `project:${p.id}`,
			group: "Projects",
			fields: [p.name, p.code, p.client?.name],
			archived,
			label: p.name,
			detail: [p.client?.name, archived ? "archived" : null]
				.filter(Boolean)
				.join(" · "),
			hint: p.code,
			drill: { id: p.id, name: p.name },
			icon,
			run: run(overview.go),
		};
		const subs = pages.map((page): Entry => ({
			id: `project-page:${p.id}:${page.label}`,
			group: "Project pages",
			fields: [`${p.name} ${page.label}`, `${p.code ?? ""} ${page.label}`],
			archived,
			own: [p.name, p.code, p.client?.name],
			parentId: p.id,
			label: `${p.name} ${page.label.toLowerCase()}`,
			icon,
			run: run(page.go),
		}));
		return [project, ...subs];
	});
}

function useProjectRows(orgSlug: string) {
	return useQuery(projectsQuery(orgSlug));
}

/** The people whose entries this reader may view: themselves, the people they
 *  lead, or everyone for an admin. Reports applies the same rule. */
const canViewPerson = (
	isAdmin: boolean,
	userId: string,
	led: string[] | undefined,
	personId: string,
) => isAdmin || personId === userId || (led ?? []).includes(personId);

type Pieces = {
	projects: ProjectRow[];
	clients: { id: string; name: string }[];
	people: { userId: string; name: string }[];
	tasks: { id: string; name: string; group: string }[];
	chats: { id: string; title: string }[];
};

function peopleEntries(
	people: Pieces["people"],
	visible: (personId: string) => boolean,
	reportFor: (search: { person: string }) => () => void,
): Entry[] {
	return people
		.filter((p) => visible(p.userId))
		.map((person): Entry => ({
			id: `person:${person.userId}`,
			group: "People",
			fields: [person.name],
			label: person.name,
			icon: (
				<PersonAvatar
					name={person.name}
					userId={person.userId}
					size="sm"
					className="size-7"
				/>
			),
			run: reportFor({ person: person.userId }),
		}));
}

export function useEntries(audience: Audience, close: () => void): EntryList {
	const { orgSlug, userId, isAdmin, assistantAvailable } = audience;
	const { singleOrg } = audience;
	const navigate = useNavigate();
	const { theme, toggle } = useTheme();
	const signOut = useSignOut();
	const access = useQuery(myAccessQuery(orgSlug));
	const projects = useProjectRows(orgSlug);
	const clients = useQuery(clientsQuery(orgSlug));
	const people = useQuery(directoryQuery(orgSlug));
	const tasks = useQuery(selectableTasksQuery(orgSlug));
	const chats = useQuery({
		...conversationsQuery(orgSlug),
		enabled: assistantAvailable,
	});
	const extra = useExtraEntries(orgSlug, singleOrg, close);
	const canManageClients = isAdmin || !!access.data?.isLeadSomewhere;
	const canCreate = !!access.data?.canCreateProjects;
	const led = access.data?.peopleLed;
	const pending = [access, projects, clients, people, tasks, chats].some(
		(query) => query.isLoading,
	);

	const entries = useMemo(() => {
		const run: Run = (action) => () => {
			close();
			void action();
		};
		const reportFor = (search: { client?: string; person?: string }) =>
			run(() =>
				navigate({
					to: "/$orgSlug/reports",
					params: { orgSlug },
					search: { tab: "time", view: "breakdown", ...search },
				}),
			);
		const taskPage: OrgRoutePath = isAdmin
			? "/$orgSlug/settings/tasks"
			: "/$orgSlug/settings/preferences";
		const rows: Pieces = {
			projects: projects.data ?? [],
			clients: clients.data ?? [],
			people: people.data ?? [],
			tasks: tasks.data ?? [],
			chats: chats.data ?? [],
		};
		const projectEntryList = projectEntries(
			rows.projects,
			{ ...audience, orgSlug, isAdmin },
			navigate,
			run,
		);
		// A client is worth a row when the reader can view one of its projects.
		const viewableClients = new Set(
			rows.projects
				.filter((p) => projectPageAccess(isAdmin, p.myRole).canView)
				.map((p) => p.client?.id),
		);
		const ThemeIcon = theme === "dark" ? SunIcon : MoonIcon;
		const themeLabel = `Switch to ${theme === "dark" ? "light" : "dark"} mode`;
		const list: Entry[] = [
			...pageEntries(
				pageList(audience, canManageClients),
				canCreate,
				orgSlug,
				navigate,
				run,
			),
			...projectEntryList,
			...rows.tasks.map((task): Entry => ({
				id: `task:${task.id}`,
				group: "Tasks",
				fields: [task.name, task.group],
				label: task.name,
				detail: task.group,
				icon: <TagIcon className={ICON_CLASS} />,
				run: run(() => navigate({ to: taskPage, params: { orgSlug } })),
			})),
			...rows.clients
				.filter((c) => isAdmin || viewableClients.has(c.id))
				.map((c): Entry => ({
					id: `client:${c.id}`,
					group: "Clients",
					fields: [c.name],
					label: c.name,
					icon: <BuildingsIcon className={ICON_CLASS} />,
					run: reportFor({ client: c.id }),
				})),
			...peopleEntries(
				rows.people,
				(personId) => canViewPerson(isAdmin, userId, led, personId),
				reportFor,
			),
			...rows.chats.map((chat): Entry => ({
				id: `chat:${chat.id}`,
				group: "Conversations",
				fields: [chat.title],
				label: chat.title,
				icon: <ChatCircleDotsIcon className={ICON_CLASS} />,
				run: run(() =>
					navigate({
						to: "/$orgSlug/assistant",
						params: { orgSlug },
						search: { c: chat.id },
					}),
				),
			})),
			{
				id: "action:theme",
				group: "Actions",
				fields: [themeLabel],
				keywords: ["theme", "dark", "light", "appearance"],
				label: themeLabel,
				icon: <ThemeIcon className={ICON_CLASS} />,
				run: run(async () => toggle()),
			},
			{
				id: "action:sign-out",
				group: "Actions",
				fields: ["Log out"],
				keywords: ["sign out", "logout"],
				label: "Log out",
				icon: <SignOutIcon className={ICON_CLASS} />,
				run: run(signOut),
			},
			...extra.entries,
		];
		return list;
	}, [
		projects.data,
		clients.data,
		people.data,
		tasks.data,
		chats.data,
		extra.entries,
		audience,
		orgSlug,
		userId,
		isAdmin,
		canManageClients,
		canCreate,
		led,
		theme,
		toggle,
		signOut,
		navigate,
		close,
	]);
	return { entries, pending: pending || extra.pending };
}
