import {
	BuildingsIcon,
	MagnifyingGlassIcon,
	SparkleIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";

import { useOpenAsk } from "#/components/assistant/ask-assistant.tsx";
import { PersonAvatar } from "#/components/person-avatar.tsx";
import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import { settingsSubNavItems } from "#/components/settings-nav.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#/components/ui/dialog.tsx";
import { arrangeEntries, type CommandEntry } from "#/lib/command-bar.ts";
import {
	ASSISTANT_ITEM,
	AUDIT_LOG_ITEM,
	type NavItem,
	REPORTS_ITEM,
	SETTINGS_ITEM,
	WORK_ITEMS,
} from "#/lib/nav-items.ts";
import { cn } from "#/lib/utils.ts";
import { myAccessQuery } from "#/queries/access.ts";
import { clientsQuery } from "#/queries/clients.ts";
import { directoryQuery } from "#/queries/members.ts";
import { projectsQuery } from "#/queries/projects.ts";

// The Ctrl/Cmd K command bar: jump to a project, client, person or page, or
// hand the query to the assistant.

const CommandBarContext = createContext<(open: boolean) => void>(() => {});

/** Opens or closes the command bar. */
export const useCommandBar = () => useContext(CommandBarContext);

type Audience = {
	orgSlug: string;
	isAdmin: boolean;
	isPlatformAdmin: boolean;
	assistantAvailable: boolean;
};

export function CommandBarProvider({
	children,
	...audience
}: Audience & { children: ReactNode }) {
	const [open, setOpen] = useState(false);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const chord = event.metaKey || event.ctrlKey;
			if (!chord || event.shiftKey || event.altKey || event.isComposing) return;
			if (event.key.toLowerCase() !== "k") return;
			event.preventDefault();
			setOpen((current) => !current);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	return (
		<CommandBarContext.Provider value={setOpen}>
			{children}
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent showCloseButton={false} className="sm:max-w-xl">
					<CommandBody {...audience} close={() => setOpen(false)} />
				</DialogContent>
			</Dialog>
		</CommandBarContext.Provider>
	);
}

type Entry = CommandEntry & {
	label: string;
	detail?: string | null;
	hint?: string | null;
	icon: ReactNode;
	run: () => void;
};

type Option = Omit<Entry, "group" | "fields"> & { group: string };

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

function pageEntry(item: NavItem, go: (item: NavItem) => void): Entry {
	return {
		id: `page:${item.to}`,
		group: "Pages",
		fields: [item.label],
		label: item.label,
		icon: <item.icon className={ICON_CLASS} />,
		run: () => go(item),
	};
}

function useEntries(
	{ orgSlug, isAdmin, isPlatformAdmin, assistantAvailable }: Audience,
	close: () => void,
): Entry[] {
	const navigate = useNavigate();
	const { data: access } = useQuery(myAccessQuery(orgSlug));
	const { data: projects } = useQuery(projectsQuery(orgSlug));
	const { data: clients } = useQuery(clientsQuery(orgSlug));
	const { data: people } = useQuery(directoryQuery(orgSlug));
	const canManageClients = isAdmin || !!access?.isLeadSomewhere;

	return useMemo(() => {
		const done = (action: () => Promise<void>) => () => {
			close();
			void action();
		};
		const go = (item: NavItem) =>
			done(() => navigate({ to: item.to, params: { orgSlug } }))();
		const report = (search: { client?: string; person?: string }) =>
			done(() =>
				navigate({
					to: "/$orgSlug/reports",
					params: { orgSlug },
					search: { tab: "time", view: "breakdown", ...search },
				}),
			);
		const pages: NavItem[] = [
			...WORK_ITEMS,
			REPORTS_ITEM,
			...(isAdmin ? [AUDIT_LOG_ITEM] : []),
			...(assistantAvailable ? [ASSISTANT_ITEM] : []),
			SETTINGS_ITEM,
			...settingsSubNavItems({ isAdmin, canManageClients, isPlatformAdmin }),
		];
		return [
			...pages.map((item) => pageEntry(item, go)),
			...(projects ?? [])
				.filter((p) => p.status !== "archived")
				.map((p): Entry => ({
					id: `project:${p.id}`,
					group: "Projects",
					fields: [p.name, p.code, p.client?.name],
					label: p.name,
					detail: p.client?.name,
					hint: p.code,
					icon: <ProjectIcon icon={p.icon} name={p.name} size="sm" />,
					run: done(() =>
						navigate({
							to: "/$orgSlug/projects/$projectId",
							params: { orgSlug, projectId: p.id },
						}),
					),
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
		];
	}, [
		projects,
		clients,
		people,
		orgSlug,
		isAdmin,
		isPlatformAdmin,
		assistantAvailable,
		canManageClients,
		navigate,
		close,
	]);
}

function CommandBody({ close, ...audience }: Audience & { close: () => void }) {
	const openAsk = useOpenAsk();
	const entries = useEntries(audience, close);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);

	const options: Option[] = arrangeEntries(entries, query);
	const asked = query.trim();
	if (openAsk && asked) {
		options.push({
			id: "ask",
			group: "Assistant",
			label: `Ask the assistant: ${asked}`,
			icon: <SparkleIcon className={ICON_CLASS} />,
			run: () => {
				close();
				openAsk(asked);
			},
		});
	}
	const current = Math.min(active, options.length - 1);

	useEffect(() => {
		document
			.getElementById(optionId(current))
			?.scrollIntoView({ block: "nearest" });
	}, [current]);

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing || options.length === 0) return;
		if (event.key === "Enter") {
			event.preventDefault();
			options[current]?.run();
			return;
		}
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step === undefined) return;
		event.preventDefault();
		setActive((current + step + options.length) % options.length);
	};

	return (
		// Cancels the dialog body's padding: the bar is flush to the popup edge.
		<div className="-m-6 flex min-h-0 flex-col">
			<DialogTitle className="sr-only">Command bar</DialogTitle>
			<DialogDescription className="sr-only">
				Search projects, clients, people and pages.
			</DialogDescription>
			<div className="flex h-13 items-center gap-2.5 border-b px-4">
				<MagnifyingGlassIcon className="size-4.5 shrink-0 text-muted-foreground" />
				<input
					autoFocus
					role="combobox"
					aria-label="Search"
					aria-expanded
					aria-controls="command-bar-list"
					aria-autocomplete="list"
					aria-activedescendant={
						options.length > 0 ? optionId(current) : undefined
					}
					placeholder="Go to a project, person or page"
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActive(0);
					}}
					onKeyDown={onKeyDown}
					className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
				/>
			</div>
			<div
				id="command-bar-list"
				// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a combobox list that keeps focus in the input; select and datalist cannot do it
				role="listbox"
				aria-label="Results"
				className="max-h-[min(56vh,460px)] overflow-y-auto overscroll-contain p-1.5"
			>
				{options.length === 0 && (
					<p className="px-2.5 py-6 text-center text-sm text-muted-foreground">
						Nothing matches.
					</p>
				)}
				{options.map((option, index) => (
					<OptionRow
						key={option.id}
						option={option}
						index={index}
						selected={index === current}
						firstOfGroup={options[index - 1]?.group !== option.group}
						onHover={() => setActive(index)}
					/>
				))}
			</div>
		</div>
	);
}

const optionId = (index: number) => `command-bar-option-${index}`;

function OptionRow({
	option,
	index,
	selected,
	firstOfGroup,
	onHover,
}: {
	option: Option;
	index: number;
	selected: boolean;
	firstOfGroup: boolean;
	onHover: () => void;
}) {
	return (
		<>
			{firstOfGroup && (
				<div role="presentation" className="eyebrow px-2.5 pt-2.5 pb-1">
					{option.group}
				</div>
			)}
			{/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the input owns the keys (Enter runs the active option) */}
			<div
				id={optionId(index)}
				// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an option of the listbox above; focus stays in the input
				role="option"
				aria-selected={selected}
				tabIndex={-1}
				onMouseMove={onHover}
				onClick={option.run}
				className={cn(
					"flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1 text-sm text-muted-foreground",
					selected && "bg-muted text-foreground",
				)}
			>
				{option.icon}
				<span className="min-w-0 truncate text-foreground">{option.label}</span>
				{option.detail && (
					<span className="min-w-0 truncate text-muted-foreground">
						{option.detail}
					</span>
				)}
				{option.hint && (
					<span className="mono ml-auto shrink-0 text-2xs text-muted-foreground">
						{option.hint}
					</span>
				)}
			</div>
		</>
	);
}
