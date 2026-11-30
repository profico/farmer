import { editBlockReason } from "@farmer/core/lib/assistant-edit";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";

import {
	Answer,
	AnswerActions,
	StreamingAnswer,
} from "#/components/assistant/answer.tsx";
import {
	type AssistantRun,
	type PendingApproval,
	useAssistantActions,
	useAssistantRun,
} from "#/components/assistant/assistant-runs.tsx";
import { MobileChatBar } from "#/components/assistant/chat-rail.tsx";
import { ContextMeter } from "#/components/assistant/context-meter.tsx";
import {
	ApprovalCard,
	AssistantLoader,
	ToolTraceList,
} from "#/components/assistant/primitives.tsx";
import { PromptBar } from "#/components/assistant/prompt-bar.tsx";
import { ShareChatButton } from "#/components/assistant/share-chat.tsx";
import {
	LastQuestionActions,
	StoredWriteTrace,
} from "#/components/assistant/stored-turn.tsx";
import { useSuggestions } from "#/components/assistant/use-suggestions.ts";
import { UserMessage } from "#/components/assistant/user-message.tsx";
import { FadeSwap } from "#/components/ui/fade-swap.tsx";
import { ScrollFade } from "#/components/ui/scroll-fade.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { conversationQuery } from "#/queries/assistant.ts";
import { queryKeys } from "#/queries/keys.ts";
import {
	createConversation,
	type getConversation,
} from "#/server/assistant.ts";

type StoredMessage = Awaited<
	ReturnType<typeof getConversation>
>["messages"][number];
type Send = (text: string) => Promise<boolean>;

export type ChatThreadProps = {
	/** The open thread, or null for a new chat. The caller owns it. */
	conversationId: string | null;
	/** Called with the id of a thread that this component just started. */
	onConversationChange: (id: string) => void | Promise<void>;
	timezone: string;
	/** `page` is the full screen, `rail` the narrow panel beside other pages. */
	variant: "page" | "rail";
};

/**
 * Lands the transcript at its end, once, as this thread's content mounts.
 *
 * It renders nothing and exists for its timing: it is keyed with the panel
 * around it, so its layout effect runs on the frame the new transcript enters
 * the DOM — the point at which `scrollHeight` first means the thread you
 * clicked. The same effect written on the page would run on the frame the URL
 * changed, which is a scroll to the end of the thread you just left.
 *
 * A layout effect, not an effect: the position is set before the browser paints,
 * so a thread opens AT its newest message rather than opening at the top and
 * being moved.
 */
function PinToEnd({ pin }: { pin: () => void }) {
	useLayoutEffect(() => {
		pin();
	}, [pin]);
	return null;
}

// The approval card, from the stored row when no turn is in flight.
//
// `pendingApproval` lives on the message (assistant.service.ts) precisely so a
// write waiting for consent outlives the SSE connection that proposed it.
// Without this fallback the database would remember the pending write and the
// page would not, leaving a conversation that is suspended forever with nothing
// on screen to resolve it — and the next question then 400s, because the
// model's tool_call has no result.
function findStoredPending(messages: StoredMessage[]): PendingApproval | null {
	const index = messages.findIndex((message) => message.pendingApproval);
	const row = messages[index];
	if (!row) return null;
	// Only the tool rows of THIS turn answer its calls — up to the next
	// assistant row. A provider may reuse call ids across turns, and an older
	// turn's answer to the same id would hide a card that is really waiting.
	// Mirrors `turnRows` in assistant.service.ts.
	const after = messages.slice(index + 1);
	const end = after.findIndex((message) => message.role === "assistant");
	const answered = new Set(
		(end === -1 ? after : after.slice(0, end))
			.filter((message) => message.role === "tool")
			.map((message) => message.toolCallId),
	);
	const call = row.toolCalls?.find((entry) => !answered.has(entry.id));
	if (!call) return null;
	return {
		toolCallId: call.id,
		name: call.name,
		summary: row.approvalSummary ?? call.name.replaceAll("_", " "),
		arguments: call.arguments,
		// The rows as they were when consent was asked for, and whether they
		// were tickable then — both stored on the row for the same reason the
		// summary is (see the column's note in db/schema/assistant.ts).
		preview: row.approvalPreview ?? null,
		selectable: Boolean(row.approvalPreview?.selectable),
	};
}

// Edit and Retry belong to the last question, and only when nothing runs
// and no write of that turn still stands. The server checks again.
function blockReason(
	messages: StoredMessage[],
	lastUserIndex: number,
	busy: { streaming: boolean; pending: boolean },
) {
	if (busy.streaming) return "Wait for the answer to finish.";
	if (busy.pending) return "Answer the card first.";
	return editBlockReason(
		messages
			.slice(lastUserIndex)
			.filter((m) => m.changed)
			.map((m) => ({ undoable: Boolean(m.undo) })),
	);
}

function Hero({
	rail,
	orgSlug,
	timezone,
	send,
}: {
	rail: boolean;
	orgSlug: string;
	timezone: string;
	send: Send;
}) {
	// Here, not in the thread: the rail is on every page, and only the hero reads these.
	const suggestions = useSuggestions(orgSlug, timezone);
	const Heading = rail ? "h2" : "h1";
	return (
		<div className={`flex flex-col gap-4 ${rail ? "pt-4" : "pt-10"}`}>
			<Heading className={rail ? "h2" : "h1"}>What can I help with?</Heading>
			<p className="lede">
				I can read your tracked time and log more of it — anything I'd write is
				shown to you first.
			</p>
			<div className="mt-2 flex flex-col items-start gap-1.5">
				{suggestions.map((suggestion) => (
					<button
						key={suggestion}
						type="button"
						onClick={() => void send(suggestion)}
						className="rounded-control px-2.5 py-1.5 text-left text-[13px] text-ink-2 shadow-hairline transition-colors duration-(--dur-fast) hover:bg-hover hover:text-ink"
					>
						{suggestion}
					</button>
				))}
			</div>
		</div>
	);
}

type StoredRowProps = {
	messages: StoredMessage[];
	index: number;
	conversationId: string | null;
	lastUserIndex: number;
	editBlock: string | null;
	editing: boolean;
	setEditing: (on: boolean) => void;
	onRestore: (text: string) => void;
	locked: boolean;
	send: Send;
};

function UserRow(props: StoredRowProps & { message: StoredMessage }) {
	const { message, index, conversationId } = props;
	const isLast = index === props.lastUserIndex && conversationId;
	return (
		<div className="flex flex-col gap-1">
			{!(isLast && props.editing) && <UserMessage text={message.content} />}
			{isLast && (
				<LastQuestionActions
					conversationId={conversationId}
					text={message.content}
					reason={props.editBlock}
					onSend={props.send}
					onRestore={props.onRestore}
					editing={props.editing}
					onEditingChange={props.setEditing}
				/>
			)}
		</div>
	);
}

function ToolRow({ messages, index, conversationId, locked }: StoredRowProps) {
	const message = messages[index];
	if (!message || !conversationId) return null;
	if (!message.undo && !message.undoneAt) return null;
	const call = messages
		.slice(0, index)
		.reverse()
		.flatMap((m) => m.toolCalls ?? [])
		.find((c) => c.id === message.toolCallId);
	if (!call) return null;
	return (
		<StoredWriteTrace
			conversationId={conversationId}
			messageId={message.id}
			trace={{
				toolCallId: call.id,
				name: call.name,
				arguments: call.arguments,
			}}
			done={Boolean(message.undoneAt)}
			locked={locked}
		/>
	);
}

function AnswerRow({
	text,
	locked,
	send,
}: {
	text: string;
	locked: boolean;
	send: Send;
}) {
	// An assistant row with no text is a pure tool turn; its trace
	// is rendered live above and its persisted form has nothing to
	// show, so it stays out of the transcript.
	if (!text.trim()) return null;
	return (
		// The group is what reveals the actions on hover — on the
		// whole answer, not on a strip under it, so the target is the
		// thing you were already reading.
		<div className="group/answer flex flex-col gap-2">
			<Answer
				text={text}
				onFollowUp={locked ? undefined : (prompt) => void send(prompt)}
			/>
			<AnswerActions text={text} />
		</div>
	);
}

function StoredRow(props: StoredRowProps) {
	const message = props.messages[props.index];
	if (!message) return null;
	if (message.role === "user") return <UserRow {...props} message={message} />;
	if (message.role === "tool") return <ToolRow {...props} />;
	return (
		<AnswerRow text={message.content} locked={props.locked} send={props.send} />
	);
}

type LiveTurnProps = {
	stream: AssistantRun;
	pending: PendingApproval | null;
	conversationId: string | null;
	sentMessageStored: boolean;
};

function LiveApproval({
	pending,
	busy,
	conversationId,
}: {
	pending: PendingApproval | null;
	busy: boolean;
	conversationId: string | null;
}) {
	const actions = useAssistantActions();
	if (!pending || !conversationId) return null;
	return (
		<ApprovalCard
			pending={pending}
			busy={busy}
			onDecide={(decision, selectedRowIds) =>
				void actions.resolve(
					conversationId,
					pending.toolCallId,
					decision,
					selectedRowIds,
				)
			}
		/>
	);
}

// The turn in flight, below the stored rows: it belongs to what is happening
// now rather than to the thread on screen.
function LiveTurn({
	stream,
	pending,
	conversationId,
	sentMessageStored,
}: LiveTurnProps) {
	return (
		<>
			{/* What was just typed, until the turn ends and the server's own
			    copy of it arrives with everything else. Without it a question
			    vanishes on send and the screen shows only the model working —
			    on a turn that runs tools, for long enough to wonder whether
			    the message was sent at all. */}
			{stream.sentMessage !== null && !sentMessageStored && (
				<UserMessage text={stream.sentMessage} />
			)}

			{stream.traces.length > 0 && (
				<ToolTraceList
					traces={stream.traces}
					working={stream.isStreaming && !pending}
				/>
			)}

			{/* Not `Answer`: the turn in flight is paced and revealed, and
			    the stored rows above it are neither. See `StreamingAnswer`
			    and `typeset.ts`. */}
			{stream.streamingText && (
				<StreamingAnswer
					text={stream.streamingText}
					streaming={stream.isStreaming}
				/>
			)}

			{stream.isStreaming &&
				!stream.streamingText &&
				stream.traces.length === 0 && <AssistantLoader />}

			<LiveApproval
				pending={pending}
				busy={stream.isStreaming}
				conversationId={conversationId}
			/>

			{stream.error && (
				<p className="text-sm text-destructive">{stream.error}</p>
			)}
		</>
	);
}

// Follow the transcript's end. Scrolling the container rather than the
// document: the screen owns the viewport height, so the document never scrolls.
//
// A ResizeObserver rather than an effect on the things that grow it, because
// height arrives later than state does — a thread mounts, then its tables lay
// out, then a web font swaps in, and each of those moves the end of the
// transcript after the render that "finished" it. Watching the height itself
// covers all three, plus the streamed answer growing a line at a time.
function useStickToEnd(viewKey: string) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const pinToEnd = useCallback(() => {
		const element = scrollRef.current;
		if (element) element.scrollTop = element.scrollHeight;
	}, []);
	// Whether the transcript is following its own end. Reading up is a decision,
	// and an answer that arrives while you are three screens back should not
	// haul you down to it — so this stops being true the moment the reader
	// scrolls away from the bottom, and starts again when they return.
	const pinnedRef = useRef(true);

	useEffect(() => {
		const element = scrollRef.current;
		if (!element) return;
		const stick = () => {
			if (pinnedRef.current) pinToEnd();
		};
		const onScroll = () => {
			// A screenful of slack: "near the end" is where the next answer would
			// still be in view, not the last pixel, which momentum scrolling and
			// sub-pixel layout both undershoot.
			const distance =
				element.scrollHeight - element.scrollTop - element.clientHeight;
			pinnedRef.current = distance < 96;
		};
		element.addEventListener("scroll", onScroll, { passive: true });
		const observer = new ResizeObserver(stick);
		observer.observe(element);
		// The column inside it is what actually grows; the viewport's own height
		// only changes when the window does, which is the other reason to stick.
		const column = element.firstElementChild;
		if (column) observer.observe(column);
		return () => {
			element.removeEventListener("scroll", onScroll);
			observer.disconnect();
		};
	}, [pinToEnd]);

	// Opening a thread follows it again, whatever the last one was left at.
	// The jump itself belongs to `PinToEnd` inside the panel, which mounts with
	// the new transcript rather than with the decision to show it.
	useLayoutEffect(() => {
		pinnedRef.current = true;
	}, [viewKey]);

	return { scrollRef, pinToEnd };
}

// What only the full page has: the phone's thread bar and the share button.
function PageChrome({
	orgSlug,
	conversationId,
}: {
	orgSlug: string;
	conversationId: string | null;
}) {
	return (
		<>
			{/* Phone only, and it renders nothing above `md`: the thread list and
			    the Browse/Chat switch both live in the sidebar, which doesn't
			    exist at this width. */}
			<MobileChatBar orgSlug={orgSlug} />
			{conversationId && (
				<div className="absolute top-3 right-4 z-10 hidden md:block">
					<ShareChatButton orgSlug={orgSlug} conversationId={conversationId} />
				</div>
			)}
		</>
	);
}

function Composer({
	rail,
	conversationId,
	stream,
	disabled,
	pending,
	restore,
	send,
}: {
	rail: boolean;
	conversationId: string | null;
	stream: AssistantRun;
	disabled: boolean;
	pending: boolean;
	restore: { text: string } | null;
	send: Send;
}) {
	const actions = useAssistantActions();
	return (
		<PromptBar
			onSend={send}
			onStop={() => {
				if (conversationId) actions.stop(conversationId);
			}}
			busy={stream.isStreaming}
			disabled={disabled}
			placeholder={
				pending ? "Approve or decline the card above to continue" : undefined
			}
			// The rail sits on every page, so focusing it would steal the focus of
			// whatever the person is doing there.
			autoFocus={!rail}
			focusKey={conversationId}
			restore={restore}
			flat={rail}
		/>
	);
}

const SPACING = {
	page: { column: "px-4 pt-4 md:pt-8", composer: "px-4 pb-4" },
	rail: {
		column: "px-(--island-px) pt-3",
		composer:
			"px-[calc(var(--island-px)-0.5rem)] pb-[calc(var(--island-px)-0.5rem)]",
	},
};

function useThread(orgSlug: string, conversationId: string | null) {
	return useQuery({
		...conversationQuery(orgSlug, conversationId ?? ""),
		enabled: Boolean(conversationId),
		// Hold the thread you were reading on screen until the one you clicked has
		// arrived. Without it the transcript empties the moment the URL changes,
		// so a switch read as: thread → the "What can I help with?" hero for a
		// frame → thread. The swap below then happens ONCE, on content that is
		// already there, which is also what makes landing at the bottom possible —
		// you cannot scroll to the end of a transcript that has not loaded.
		//
		// Only when another thread is actually on its way, though. "New chat" is
		// the one navigation with nothing arriving to replace the placeholder —
		// the query is `enabled: false` and never refetches — so holding it there
		// left the previous conversation on screen for the whole of the new one,
		// with `viewKey` still naming it so even the swap could not clear it.
		placeholderData: conversationId ? (previous) => previous : undefined,
	}).data;
}

function useSendMessage(
	orgSlug: string,
	conversationId: string | null,
	onConversationChange: ChatThreadProps["onConversationChange"],
) {
	const queryClient = useQueryClient();
	const actions = useAssistantActions();
	const startChat = useMutation({
		mutationFn: () => createConversation({ data: {} }),
		onSuccess: async (conversation) => {
			await onConversationChange(conversation.id);
			await queryClient.invalidateQueries({
				queryKey: [...queryKeys(orgSlug).assistant, "conversations"],
			});
		},
		onError: (error) => toast.error(error.message ?? "Could not start a chat"),
	});

	/** Whether the message reached the server. The composer reads it to decide
	 *  whether to hand the draft back — see `PromptBar`. */
	const send: Send = async (text) => {
		let id = conversationId;
		if (!id) {
			// A thread that could not be started has nothing to hold the message,
			// so this counts as undelivered like any other refusal. `startChat`
			// has already said so in a toast.
			const conversation = await startChat.mutateAsync().catch(() => null);
			if (!conversation) return false;
			id = conversation.id;
		}
		return actions.send(id, text);
	};
	return { startChat, send };
}

function deriveTurn(rows: StoredMessage[] | undefined, stream: AssistantRun) {
	const messages = rows ?? [];
	// Whether the server's own row for the message in flight is already in the
	// transcript. It normally is not — the refetch that brings it in is the
	// one at the END of the turn, by which point the live copy has been dropped.
	// A thread refetched MID-turn is the exception: the 30s `staleTime` runs out
	// while you are reading another thread, coming back re-runs the loader, and
	// the stored row lands with the turn still working. Drawn unconditionally,
	// the question then sat on screen twice until the answer finished.
	const sentMessageStored =
		stream.sentMessageId !== null &&
		messages.some((message) => message.id === stream.sentMessageId);

	const pending = stream.pending ?? findStoredPending(messages);
	const lastUserIndex = messages.map((m) => m.role).lastIndexOf("user");
	const editBlock = blockReason(messages, lastUserIndex, {
		streaming: stream.isStreaming,
		pending: Boolean(pending),
	});
	return { messages, sentMessageStored, pending, lastUserIndex, editBlock };
}

export function ChatThread({
	conversationId,
	onConversationChange,
	timezone,
	variant,
}: ChatThreadProps) {
	const rail = variant === "rail";
	const orgSlug = useOrgSlug();

	const thread = useThread(orgSlug, conversationId);

	// The turn in flight in THIS thread, and the actions that start one. Both
	// come from the layout's `AssistantRunsProvider`, not from state here: a turn
	// belongs to its conversation, so opening another thread must not show it
	// this one's answer — and the thread list in the sidebar, which this
	// component does not contain, needs to know which threads are working.
	const stream = useAssistantRun(conversationId);
	const { startChat, send } = useSendMessage(
		orgSlug,
		conversationId,
		onConversationChange,
	);

	const { messages, sentMessageStored, pending, lastUserIndex, editBlock } =
		deriveTurn(thread?.messages, stream);
	const [restore, setRestore] = useState<{ text: string } | null>(null);

	// Which transcript is on screen — the thread that has actually loaded, not
	// the one the caller points at. They differ for as long as a click takes to
	// answer, and everything below keys off the former: the swap animates once,
	// when there is something new to show, and the scroll lands at the end of the
	// content that is really there.
	const viewKey = thread?.conversation.id ?? "new";
	// Edit mode belongs to one thread: another thread reads as not editing.
	const [editingKey, setEditingKey] = useState<string | null>(null);
	const editing = editingKey === viewKey;
	const setEditing = (on: boolean) => setEditingKey(on ? viewKey : null);

	const { scrollRef, pinToEnd } = useStickToEnd(viewKey);

	return (
		// `relative` is the composer's positioning context — it floats over this
		// column, not over the window, so it stays inside the island and off the
		// sidebar.
		<div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
			{!rail && (
				<PageChrome orgSlug={orgSlug} conversationId={conversationId} />
			)}

			{/* The transcript scrolls; the composer below it does not. The ordering
			    is the whole layout: history moves upward under the fade and the
			    thing you type into never leaves the screen. `@container` is what a
			    table or a chart inside an answer measures itself against when it
			    needs to be wider than the reading column — see `.answer-wide` in
			    styles.css. */}
			<ScrollFade
				viewportRef={scrollRef}
				className="@container min-h-0 flex-1 overflow-auto"
			>
				{/* The bottom padding is the composer's height plus its margin — the
				    transcript scrolls under a floating pill, so without it the last
				    answer stops behind the thing you reply in. */}
				<div
					className={`mx-auto flex w-full max-w-[46rem] flex-col gap-6 pb-28 ${SPACING[variant].column}`}
				>
					{/* Opening a thread is a swap, not a repaint: the one you were
					    reading lifts and fades, the one you asked for rises into its
					    place. Keyed on the LOADED thread, so it happens once. The live
					    turn stays out of it: fading it would take the answer being
					    streamed off the screen mid-sentence. */}
					<FadeSwap activeKey={viewKey} className="flex flex-col gap-6">
						<PinToEnd pin={pinToEnd} />
						{messages.length === 0 && !stream.isStreaming && (
							<Hero
								rail={rail}
								orgSlug={orgSlug}
								timezone={timezone}
								send={send}
							/>
						)}
						{messages.map((message, index) => (
							<StoredRow
								key={message.id}
								messages={messages}
								index={index}
								conversationId={conversationId}
								lastUserIndex={lastUserIndex}
								editBlock={editBlock}
								editing={editing}
								setEditing={setEditing}
								onRestore={(text) => setRestore({ text })}
								locked={stream.isStreaming || Boolean(pending)}
								send={send}
							/>
						))}
					</FadeSwap>
					<LiveTurn
						stream={stream}
						pending={pending}
						conversationId={conversationId}
						sentMessageStored={sentMessageStored}
					/>
				</div>
			</ScrollFade>

			{/* Floating, not a shelf: the transcript runs the full height and passes
			    behind it. `pointer-events-none` on the frame so the strip of ground
			    either side of the composer still scrolls the thread — only the pill
			    itself takes the mouse. */}
			<div
				className={`pointer-events-none absolute inset-x-0 bottom-0 ${SPACING[variant].composer}`}
			>
				<div className="pointer-events-auto mx-auto w-full max-w-[46rem]">
					{/* Locked while a card waits. The server reads a message typed past a
					    card as "no" to it (see `abandonPendingCalls`), which keeps the
					    thread well-formed — but that is a fallback for a stale tab, not a
					    way anybody should answer. The card is. */}
					<ContextMeter
						used={thread?.promptTokens}
						limit={thread?.contextLength}
						onNewChat={() => void startChat.mutate()}
					/>
					<Composer
						rail={rail}
						conversationId={conversationId}
						stream={stream}
						disabled={startChat.isPending || Boolean(pending)}
						pending={Boolean(pending)}
						restore={restore}
						send={send}
					/>
				</div>
			</div>
		</div>
	);
}
