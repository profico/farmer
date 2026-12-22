import { XIcon } from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";

import { Badge } from "#/components/ui/badge.tsx";
import { Button } from "#/components/ui/button.tsx";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/components/ui/popover.tsx";
import type { Notice } from "#/hooks/use-notices.ts";
import { springProductive, useHeightTransition } from "#/lib/motion.ts";
import { cn } from "#/lib/utils.ts";

/** How far each card behind the first one shows, in px. */
const EDGE = 5;
const MAX_EDGES = 2;

/** One notice at a time, with the edges of the next ones behind it. Dismiss
 *  the first and the next one comes forward. */
export function NoticeStack({
	notices,
	orgSlug,
	onNavigate,
	className,
}: {
	notices: readonly Notice[];
	orgSlug: string;
	onNavigate?: () => void;
	className?: string;
}) {
	const heightTransition = useHeightTransition();
	const stackRef = useRef<HTMLElement>(null);
	const top = notices[0];
	const edges = Math.min(notices.length - 1, MAX_EDGES);
	return (
		<AnimatePresence initial={false}>
			{top && (
				<motion.section
					ref={stackRef}
					key="notices"
					aria-label="Notices"
					tabIndex={-1}
					initial={{ height: 0, opacity: 0 }}
					animate={{ height: "auto", opacity: 1 }}
					exit={{ height: 0, opacity: 0 }}
					transition={heightTransition}
					className="shrink-0 overflow-hidden outline-none"
				>
					<div
						className={cn("relative isolate grid", className)}
						style={{ paddingBottom: edges * EDGE }}
					>
						{Array.from({ length: edges }, (_, i) => (
							<span
								key={notices[i + 1]?.id}
								aria-hidden
								className="absolute h-8 rounded-xl border bg-secondary"
								style={{
									insetInline: (i + 1) * 8,
									bottom: (edges - 1 - i) * EDGE,
									zIndex: -1 - i,
								}}
							/>
						))}
						<AnimatePresence initial={false}>
							<motion.div
								key={top.id}
								initial={{ opacity: 0, scale: 0.95, y: EDGE }}
								animate={{ opacity: 1, scale: 1, y: 0 }}
								exit={{ opacity: 0, x: -24 }}
								transition={springProductive}
								className="self-end [grid-area:1/1]"
							>
								<NoticeCard
									notice={top}
									more={notices.length - 1}
									orgSlug={orgSlug}
									onNavigate={onNavigate}
									onDismiss={() => {
										// The pressed button leaves with its card.
										stackRef.current?.focus({ preventScroll: true });
										top.dismiss();
									}}
								/>
							</motion.div>
						</AnimatePresence>
					</div>
				</motion.section>
			)}
		</AnimatePresence>
	);
}

function NoticeCard({
	notice,
	more,
	orgSlug,
	onNavigate,
	onDismiss,
}: {
	notice: Notice;
	more: number;
	orgSlug: string;
	onNavigate?: () => void;
	onDismiss: () => void;
}) {
	return (
		<div className="rounded-xl border bg-secondary p-2.5">
			<div className="flex items-start gap-2">
				<notice.icon
					className={cn(
						"mt-0.5 size-4 shrink-0",
						notice.broken ? "text-bad" : "text-primary",
					)}
				/>
				<div className="min-w-0 flex-1">
					<p className="text-sm font-medium text-foreground">{notice.title}</p>
					<p className="text-xs text-muted-foreground">{notice.body}</p>
				</div>
				<button
					type="button"
					onClick={onDismiss}
					aria-label={`Dismiss: ${notice.title}`}
					className="quiet -m-1 shrink-0 rounded-md p-1.5"
				>
					<XIcon weight="regular" className="size-3.5" />
				</button>
			</div>
			<div className="mt-2 flex items-center justify-between pl-6">
				<Button
					size="sm"
					variant="outline"
					nativeButton={false}
					render={
						<Link to={notice.to} params={{ orgSlug }} onClick={onNavigate}>
							{notice.action}
						</Link>
					}
				/>
				{more > 0 && (
					<span className="text-xs text-muted-foreground">{more} more</span>
				)}
			</div>
		</div>
	);
}

/** The stack in the sidebar. At rail width it is one icon with the count, and
 *  the stack opens beside it. */
export function SidebarNotices({
	notices,
	orgSlug,
	collapsed,
	rowClassName,
}: {
	notices: readonly Notice[];
	orgSlug: string;
	collapsed: boolean;
	/** The shape of a nav row. */
	rowClassName: string;
}) {
	const top = notices[0];
	if (!collapsed) {
		return (
			// The width of the open column, so the text does not wrap again on each
			// frame while the column opens.
			<NoticeStack
				notices={notices}
				orgSlug={orgSlug}
				className="w-[calc(var(--nav-w,15rem)-1rem-1px)]"
			/>
		);
	}
	if (!top) return null;
	return (
		<RailNotices
			top={top}
			notices={notices}
			orgSlug={orgSlug}
			rowClassName={rowClassName}
		/>
	);
}

/** Unmounts with the last notice, so a later one does not open by itself. */
function RailNotices({
	top,
	notices,
	orgSlug,
	rowClassName,
}: {
	top: Notice;
	notices: readonly Notice[];
	orgSlug: string;
	rowClassName: string;
}) {
	const [open, setOpen] = useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				className={rowClassName}
				aria-label={`Notices (${notices.length}): ${top.title}`}
			>
				<span className="relative flex shrink-0 items-center">
					<top.icon
						className={cn(
							"size-4.5 shrink-0",
							top.broken ? "text-bad" : "text-primary",
						)}
					/>
					{notices.length > 1 && (
						<Badge
							variant="secondary"
							className="absolute -top-1.5 -right-2 h-4 min-w-4 justify-center px-1 text-[10px] leading-none tabular-nums"
						>
							{notices.length}
						</Badge>
					)}
				</span>
			</PopoverTrigger>
			<PopoverContent side="right" align="end" className="w-68 p-2">
				<NoticeStack
					notices={notices}
					orgSlug={orgSlug}
					onNavigate={() => setOpen(false)}
				/>
			</PopoverContent>
		</Popover>
	);
}
