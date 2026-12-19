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

import { useExtraEntries } from "#/components/command-extra-entries.tsx";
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
	isAdmin: boolean;
	isPlatformAdmin: boolean;
	assistantAvailable: boolean;
};

export type Entry = CommandEntry & {
	label: string;
	detail?: string | null;
	hint?: string | null;
	icon: ReactNode;
	run: () => void;
};

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

// Words that find a page by what lives on it, not by its name.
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

// An action that opens the page where the thing is done. Shown only when the
// reader can reach that page.
const PAGE_ACTIONS: { label: string; to: OrgRoutePath; keywords: string[] }[] =
	[
		{ label: "Log time", to: "/$orgSlug/time", keywords: ["add", "entry"] },
		{ label: "New project", to: "/$orgSlug/projects", keywords: ["create"] },
		{
			label: "New client",
			to: "/$orgSlug/settings/clients",
			keywords: ["create"],
		},
		{
			label: "Invite a member",
			to: "/$orgSlug/settings/members",
			keywords: ["people", "add"],
		},
		{
			label: "New API token",
			to: "/$orgSlug/settings/preferences",
			keywords: ["create", "key"],
		},
		{
			label: "New webhook",
			to: "/$orgSlug/settings/webhooks",
			keywords: ["create", "endpoint"],
		},
	];

type Run = (action: () => Promise<void>) => () => void;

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
	orgSlug: string,
	navigate: ReturnType<typeof useNavigate>,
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
	const actions = PAGE_ACTIONS.filter((a) =>
		pages.some((p) => p.to === a.to),
	).map((a): Entry => ({
		id: `action:${a.label}`,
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

function projectEntries(
	rows: NonNullable<ReturnType<typeof useProjectRows>>,
	{ orgSlug, isAdmin }: Audience,
	navigate: ReturnType<typeof useNavigate>,
	run: Run,
): Entry[] {
	const pagesOf = [
		{
			label: "Overview",
			go: (projectId: string) =>
				navigate({
					to: "/$orgSlug/projects/$projectId",
					params: { orgSlug, projectId },
				}),
		},
		{
			label: "Team",
			go: (projectId: string) =>
				navigate({
					to: "/$orgSlug/projects/$projectId/team",
					params: { orgSlug, projectId },
				}),
		},
		...(isAdmin
			? [
					{
						label: "Settings",
						go: (projectId: string) =>
							navigate({
								to: "/$orgSlug/projects/$projectId/settings",
								params: { orgSlug, projectId },
							}),
					},
				]
			: []),
	];
	return rows.flatMap((p) => {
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
			run: run(() =>
				navigate({
					to: "/$orgSlug/projects/$projectId",
					params: { orgSlug, projectId: p.id },
				}),
			),
		};
		const subs = pagesOf.map((page): Entry => ({
			id: `project-page:${p.id}:${page.label}`,
			group: "Project pages",
			fields: [`${p.name} ${page.label}`, `${p.code ?? ""} ${page.label}`],
			archived,
			own: [p.name, p.code, p.client?.name],
			parentId: p.id,
			label: `${p.name} ${page.label.toLowerCase()}`,
			icon,
			run: run(() => page.go(p.id)),
		}));
		return [project, ...subs];
	});
}

function useProjectRows(orgSlug: string) {
	return useQuery(projectsQuery(orgSlug)).data;
}

export function useEntries(
	{ orgSlug, isAdmin, isPlatformAdmin, assistantAvailable }: Audience,
	close: () => void,
): Entry[] {
	const navigate = useNavigate();
	const { theme, toggle } = useTheme();
	const signOut = useSignOut();
	const { data: access } = useQuery(myAccessQuery(orgSlug));
	const projects = useProjectRows(orgSlug);
	const { data: clients } = useQuery(clientsQuery(orgSlug));
	const { data: people } = useQuery(directoryQuery(orgSlug));
	const { data: tasks } = useQuery(selectableTasksQuery(orgSlug));
	const { data: chats } = useQuery({
		...conversationsQuery(orgSlug),
		enabled: assistantAvailable,
	});
	const canManageClients = isAdmin || !!access?.isLeadSomewhere;
	const extra = useExtraEntries(orgSlug, close);

	return useMemo(() => {
		const audience = { orgSlug, isAdmin, isPlatformAdmin, assistantAvailable };
		const run: Run = (action) => () => {
			close();
			void action();
		};
		const report = (search: { client?: string; person?: string }) =>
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
		const ThemeIcon = theme === "dark" ? SunIcon : MoonIcon;
		return [
			...pageEntries(
				pageList(audience, canManageClients),
				orgSlug,
				navigate,
				run,
			),
			...projectEntries(projects ?? [], audience, navigate, run),
			...(tasks ?? []).map((task): Entry => ({
				id: `task:${task.id}`,
				group: "Tasks",
				fields: [task.name, task.group],
				label: task.name,
				detail: task.group,
				icon: <TagIcon className={ICON_CLASS} />,
				run: run(() => navigate({ to: taskPage, params: { orgSlug } })),
			})),
			...(clients ?? []).map((c): Entry => ({
				id: `client:${c.id}`,
				group: "Clients",
				fields: [c.name],
				label: c.name,
				icon: <BuildingsIcon className={ICON_CLASS} />,
				run: report({ client: c.id }),
			})),
			...(people ?? []).map((person): Entry => ({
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
				run: report({ person: person.userId }),
			})),
			...(chats ?? []).map((chat): Entry => ({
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
				fields: [`Switch to ${theme === "dark" ? "light" : "dark"} mode`],
				keywords: ["theme", "dark", "light", "appearance"],
				label: `Switch to ${theme === "dark" ? "light" : "dark"} mode`,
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
			...extra,
		];
	}, [
		extra,
		projects,
		clients,
		people,
		tasks,
		chats,
		orgSlug,
		isAdmin,
		isPlatformAdmin,
		assistantAvailable,
		canManageClients,
		theme,
		toggle,
		signOut,
		navigate,
		close,
	]);
}
