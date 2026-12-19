import { MagnifyingGlassIcon, SparkleIcon } from "@phosphor-icons/react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useState,
} from "react";

import { useOpenAsk } from "#/components/assistant/ask-assistant.tsx";
import {
	type Audience,
	type Entry,
	useEntries,
} from "#/components/command-entries.tsx";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "#/components/ui/dialog.tsx";
import { arrangeEntries, scopedEntries, scopeStep } from "#/lib/command-bar.ts";
import { cn } from "#/lib/utils.ts";

// The Ctrl/Cmd K command bar: jump to anything a person can reach, run a
// small action, or hand the query to the assistant. The body mounts only
// while the dialog is open, so its lists load then and not before.

const CommandBarContext = createContext<(open: boolean) => void>(() => {});

/** Opens or closes the command bar. */
export const useCommandBar = () => useContext(CommandBarContext);

export function CommandBarProvider({
	children,
	...audience
}: Audience & { children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const close = useCallback(() => setOpen(false), []);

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
					<CommandBody {...audience} close={close} />
				</DialogContent>
			</Dialog>
		</CommandBarContext.Provider>
	);
}

type Option = Omit<Entry, "group" | "fields"> & { group: string };

type Scope = { id: string; name: string };

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

/** The ranked rows, each group's "N more" row, and the assistant row last. */
function useOptions(
	entries: Entry[],
	query: string,
	expanded: Set<string>,
	expand: (group: string) => void,
	run: { close: () => void; openAsk: ((text?: string) => void) | null },
	scope: Scope | null,
): Option[] {
	if (scope) return scopedEntries(entries, scope.id, query);
	const { shown, hidden } = arrangeEntries(entries, query, expanded);
	const options: Option[] = [];
	for (const [index, entry] of shown.entries()) {
		options.push(entry);
		const next = shown[index + 1];
		const count = hidden[entry.group];
		if (count && next?.group !== entry.group) {
			options.push({
				id: `more:${entry.group}`,
				group: entry.group,
				label: `${count} more`,
				icon: null,
				run: () => expand(entry.group),
			});
		}
	}
	const asked = query.trim();
	if (run.openAsk && asked) {
		options.push({
			id: "ask",
			group: "Assistant",
			label: `Ask the assistant: ${asked}`,
			icon: <SparkleIcon className={ICON_CLASS} />,
			run: () => {
				run.close();
				run.openAsk?.(asked);
			},
		});
	}
	return options;
}

function CommandBody({ close, ...audience }: Audience & { close: () => void }) {
	const openAsk = useOpenAsk();
	const entries = useEntries(audience, close);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const [expanded, setExpanded] = useState<Set<string>>(new Set());
	const [scope, setScope] = useState<Scope | null>(null);

	const options = useOptions(
		entries,
		query,
		expanded,
		(group) => setExpanded((rows) => new Set(rows).add(group)),
		{ close, openAsk },
		scope,
	);
	const enter = (next: Scope | null) => {
		setScope(next);
		setQuery("");
		setActive(0);
	};
	const current = Math.min(active, options.length - 1);

	useEffect(() => {
		document
			.getElementById(optionId(current))
			?.scrollIntoView({ block: "nearest" });
	}, [current]);

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		// Tab steps into a project's pages; Shift+Tab or Backspace on an empty
		// field steps back out.
		const drill = options[current]?.drill;
		const move = scopeStep(event, {
			canDrill: Boolean(drill),
			scoped: scope !== null,
			query,
		});
		if (move) {
			event.preventDefault();
			enter(move === "into" ? (drill ?? null) : null);
			return;
		}
		if (options.length === 0) return;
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
				Search projects, tasks, clients, people, pages and actions.
			</DialogDescription>
			<div className="flex h-13 items-center gap-2.5 border-b px-4">
				<MagnifyingGlassIcon className="size-4.5 shrink-0 text-muted-foreground" />
				{scope && (
					<span className="max-w-40 shrink-0 truncate rounded-md bg-inset px-2 py-0.5 text-sm text-ink-2">
						{scope.name}
					</span>
				)}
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
					placeholder={
						scope
							? "Go to a page of this project"
							: "Go to a project, person or page, or run an action"
					}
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
				{selected && option.drill && (
					<kbd className="mono ml-auto shrink-0 rounded-sm bg-inset px-1 text-2xs text-faint">
						Tab: pages
					</kbd>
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
