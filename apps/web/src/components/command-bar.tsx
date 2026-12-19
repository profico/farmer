import { MagnifyingGlassIcon, SparkleIcon } from "@phosphor-icons/react";
import {
	createContext,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { useAsk } from "#/components/assistant/ask-assistant.tsx";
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
import {
	arrangeEntries,
	moveIndex,
	scopedEntries,
	scopeStep,
} from "#/lib/command-bar.ts";
import { cn } from "#/lib/utils.ts";

// The Ctrl/Cmd K command bar: jump to anything a person can reach, run a
// small action, or hand the query to the assistant. The body mounts only
// while the dialog is open, so its lists load then and not before.

const CommandBarContext = createContext<(open: boolean) => void>(() => {});

/** Opens or closes the command bar. */
export const useCommandBar = () => useContext(CommandBarContext);

// A popover has role="dialog" too but is not modal, so it gives way.
const MODAL =
	'[role="dialog"]:not([data-closed]):not([data-slot="popover-content"]), [role="alertdialog"]:not([data-closed])';

/** The topmost modal dialog on screen: the bar, the Ask dialog or another. */
function openModal(): "bar" | "ask" | "other" | null {
	const all = document.querySelectorAll(MODAL);
	const top = all.item(all.length - 1);
	if (!top) return null;
	if (top.hasAttribute("data-command-bar")) return "bar";
	return top.hasAttribute("data-ask-dialog") ? "ask" : "other";
}

/** What is typed in the Ask dialog's field. */
const askDraft = () =>
	document.querySelector<HTMLInputElement>("[data-ask-dialog] input")?.value ??
	"";

const isBarChord = (event: KeyboardEvent) =>
	(event.metaKey || event.ctrlKey) &&
	!event.shiftKey &&
	!event.altKey &&
	!event.isComposing &&
	event.key.toLowerCase() === "k";

export function CommandBarProvider({
	children,
	...audience
}: Audience & { children: ReactNode }) {
	const [open, setOpen] = useState(false);
	const [seed, setSeed] = useState("");
	const close = useCallback(() => setOpen(false), []);
	const ask = useAsk();
	const inputRef = useRef<HTMLInputElement>(null);
	const { orgSlug, userId, isAdmin, isPlatformAdmin } = audience;
	const { assistantAvailable, singleOrg } = audience;
	const stable = useMemo(
		() => ({
			orgSlug,
			userId,
			isAdmin,
			isPlatformAdmin,
			assistantAvailable,
			singleOrg,
		}),
		[orgSlug, userId, isAdmin, isPlatformAdmin, assistantAvailable, singleOrg],
	);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (!isBarChord(event)) return;
			const modal = openModal();
			// Another dialog keeps the keys it has; the Ask dialog gives way.
			if (modal === "other") return;
			event.preventDefault();
			if (event.repeat) return;
			// The Ask draft moves into the bar's field.
			setSeed(modal === "ask" ? askDraft() : "");
			if (modal === "ask") ask?.close();
			setOpen(modal === "ask" ? true : (current) => !current);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [ask]);

	return (
		<CommandBarContext.Provider value={setOpen}>
			{children}
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					showCloseButton={false}
					className="sm:max-w-xl"
					initialFocus={inputRef}
					data-command-bar=""
				>
					<CommandBody
						audience={stable}
						close={close}
						inputRef={inputRef}
						initialQuery={seed}
					/>
				</DialogContent>
			</Dialog>
		</CommandBarContext.Provider>
	);
}

type Option = Omit<Entry, "group" | "fields"> & { group: string };

type Scope = { id: string; name: string };

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

/** The "N more" row that ends a capped group. */
const moreRow = (group: string, count: number, expand: () => void): Option => ({
	id: `more:${group}`,
	group,
	label: `${count} more`,
	icon: null,
	run: expand,
});

/** The ranked rows, each group's "N more" row, and the assistant row last. */
function useOptions(
	entries: Entry[],
	query: string,
	expanded: Set<string>,
	setExpanded: (update: (rows: Set<string>) => Set<string>) => void,
	scope: Scope | null,
	assistant: { close: () => void; openAsk: ((text: string) => void) | null },
): Option[] {
	const { close, openAsk } = assistant;
	return useMemo(() => {
		if (scope) return scopedEntries(entries, scope.id, query);
		const { shown, hidden } = arrangeEntries(entries, query, expanded);
		const options: Option[] = [];
		for (const [index, entry] of shown.entries()) {
			options.push(entry);
			const count = hidden[entry.group];
			if (count && shown[index + 1]?.group !== entry.group) {
				options.push(
					moreRow(entry.group, count, () =>
						setExpanded((rows) => new Set(rows).add(entry.group)),
					),
				);
			}
		}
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
		return options;
	}, [entries, query, expanded, scope, setExpanded, close, openAsk]);
}

const optionId = (index: number) => `command-bar-option-${index}`;
const groupId = (group: string) =>
	`command-bar-group-${group.toLowerCase().replaceAll(" ", "-")}`;

/** Home and End belong to the caret while there is text, unless Ctrl or Meta
 *  asks for the list. */
const keepsCaret = (event: React.KeyboardEvent, query: string) =>
	(event.key === "Home" || event.key === "End") &&
	query !== "" &&
	!event.ctrlKey &&
	!event.metaKey;

/** The text of the status line: the result count, or why there is none. */
function statusText(matches: number, pending: boolean) {
	if (matches > 0) return `${matches} ${matches === 1 ? "result" : "results"}`;
	return pending ? "Loading…" : "Nothing matches.";
}

function CommandBody({
	audience,
	close,
	inputRef,
	initialQuery,
}: {
	audience: Audience;
	close: () => void;
	inputRef: RefObject<HTMLInputElement | null>;
	initialQuery: string;
}) {
	const ask = useAsk();
	const { entries, pending } = useEntries(audience, close);
	const [query, setQuery] = useState(initialQuery);
	const [active, setActive] = useState(0);
	const [expanded, setExpanded] = useState<Set<string>>(new Set());
	const [scope, setScope] = useState<Scope | null>(null);
	// Scroll the active row into view for keys only: a hover must not move the
	// list under the pointer.
	const keyboardMove = useRef(false);

	const openAsk = ask?.open ?? null;
	const options = useOptions(entries, query, expanded, setExpanded, scope, {
		close,
		openAsk,
	});
	const current = Math.min(active, options.length - 1);
	const matches = options.filter(
		(option) => option.id !== "ask" && !option.id.startsWith("more:"),
	).length;

	// Every render consumes the flag, so a later hover never scrolls.
	useEffect(() => {
		const moved = keyboardMove.current;
		keyboardMove.current = false;
		if (!moved) return;
		document
			.getElementById(optionId(current))
			?.scrollIntoView({ block: "nearest" });
	});

	// A new query or scope starts at the top of the list.
	useEffect(() => {
		document.getElementById("command-bar-list")?.scrollTo({ top: 0 });
	}, [query, scope]);

	const enter = (next: Scope | null) => {
		setScope(next);
		setQuery("");
		setActive(0);
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return;
		// Tab steps into a project's pages; Shift+Tab or Backspace on an empty
		// field steps back out.
		const drill = options[current]?.drill;
		const scopeMove = scopeStep(event, {
			canDrill: Boolean(drill),
			scoped: scope !== null,
			query,
		});
		if (scopeMove) {
			event.preventDefault();
			enter(scopeMove === "into" ? (drill ?? null) : null);
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			options[current]?.run();
			return;
		}
		if (keepsCaret(event, query)) return;
		const target = moveIndex(event.key, current, options.length);
		if (target === null) return;
		event.preventDefault();
		keyboardMove.current = true;
		setActive(target);
	};

	const open = options.length > 0;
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
					ref={inputRef}
					role="combobox"
					aria-label="Search"
					aria-expanded={open}
					aria-controls={open ? "command-bar-list" : undefined}
					aria-autocomplete="list"
					aria-activedescendant={open ? optionId(current) : undefined}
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
			{/* One status line: the count for a screen reader when there are rows,
			    the empty or loading text when there are none. */}
			<output
				className={
					matches > 0
						? "sr-only"
						: "px-2.5 py-6 text-center text-sm text-muted-foreground"
				}
			>
				{statusText(matches, pending)}
			</output>
			{open && (
				<ResultList options={options} current={current} onHover={setActive} />
			)}
		</div>
	);
}

/** Runs of options that share a group, each with the index it keeps in the
 *  whole list. */
function groupRuns(options: Option[]) {
	const runs: { group: string; items: { option: Option; index: number }[] }[] =
		[];
	for (const [index, option] of options.entries()) {
		const last = runs.at(-1);
		if (last?.group === option.group) last.items.push({ option, index });
		else runs.push({ group: option.group, items: [{ option, index }] });
	}
	return runs;
}

function ResultList({
	options,
	current,
	onHover,
}: {
	options: Option[];
	current: number;
	onHover: (index: number) => void;
}) {
	return (
		<div
			id="command-bar-list"
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a combobox list that keeps focus in the input; select and datalist cannot do it
			role="listbox"
			aria-label="Results"
			className="max-h-[min(56vh,460px)] overflow-y-auto overscroll-contain p-1.5"
		>
			{groupRuns(options).map(({ group, items }) => (
				<fieldset
					key={group}
					aria-labelledby={groupId(group)}
					className="m-0 min-w-0 border-0 p-0"
				>
					<div
						id={groupId(group)}
						role="presentation"
						className="eyebrow px-2.5 pt-2.5 pb-1"
					>
						{group}
					</div>
					{items.map(({ option, index }) => (
						<OptionRow
							key={option.id}
							option={option}
							index={index}
							selected={index === current}
							onHover={() => onHover(index)}
						/>
					))}
				</fieldset>
			))}
		</div>
	);
}

function OptionRow({
	option,
	index,
	selected,
	onHover,
}: {
	option: Option;
	index: number;
	selected: boolean;
	onHover: () => void;
}) {
	return (
		<>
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
