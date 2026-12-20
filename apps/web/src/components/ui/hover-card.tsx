"use client";

import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { AnimatePresence, motion } from "motion/react";
import * as React from "react";

import {
	menuPopupVariants,
	type PopupPresence,
	springProductive,
	useControllableOpen,
} from "#/lib/motion.ts";
import { popupLayer } from "#/lib/popup-layer.ts";
import { cn } from "#/lib/utils.ts";

// The popover.tsx presence bridge, on Base UI's PreviewCard: it opens on hover
// and on keyboard focus, never on a tap, so a touch screen only follows the link.
const HoverCardPresenceContext =
	React.createContext<PopupPresence<PreviewCardPrimitive.Root.Actions> | null>(
		null,
	);

function HoverCard({
	open,
	defaultOpen,
	onOpenChange,
	children,
	...props
}: PreviewCardPrimitive.Root.Props) {
	const [value, setOpen] =
		useControllableOpen<PreviewCardPrimitive.Root.ChangeEventDetails>({
			open,
			defaultOpen,
			onOpenChange,
		});
	const actionsRef = React.useRef<PreviewCardPrimitive.Root.Actions | null>(
		null,
	);
	const presence = React.useMemo(() => ({ open: value, actionsRef }), [value]);

	return (
		<HoverCardPresenceContext.Provider value={presence}>
			<PreviewCardPrimitive.Root
				open={value}
				onOpenChange={setOpen}
				actionsRef={actionsRef}
				{...props}
			>
				{children}
			</PreviewCardPrimitive.Root>
		</HoverCardPresenceContext.Provider>
	);
}

function HoverCardTrigger({
	delay = 400,
	closeDelay = 150,
	...props
}: PreviewCardPrimitive.Trigger.Props) {
	return (
		<PreviewCardPrimitive.Trigger
			data-slot="hover-card-trigger"
			delay={delay}
			closeDelay={closeDelay}
			{...props}
		/>
	);
}

function HoverCardContent({
	align = "start",
	side = "bottom",
	sideOffset = 6,
	className,
	...props
}: PreviewCardPrimitive.Popup.Props &
	Pick<
		PreviewCardPrimitive.Positioner.Props,
		"align" | "side" | "sideOffset"
	>) {
	const presence = React.useContext(HoverCardPresenceContext);
	const open = presence?.open ?? false;
	const actionsRef = presence?.actionsRef;

	return (
		<PreviewCardPrimitive.Portal container={popupLayer()} keepMounted>
			<PreviewCardPrimitive.Positioner
				className="isolate z-50 outline-none"
				align={align}
				side={side}
				sideOffset={sideOffset}
			>
				<AnimatePresence
					initial={false}
					onExitComplete={() => actionsRef?.current?.unmount()}
				>
					{open && (
						<PreviewCardPrimitive.Popup
							key="hover-card-content"
							data-slot="hover-card-content"
							className={cn(
								"popup-scaled z-50 w-72 origin-(--transform-origin) rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-[var(--shadow-pop)] outline-none",
								className,
							)}
							render={
								<motion.div
									variants={menuPopupVariants}
									initial="closed"
									animate="open"
									exit="closed"
									transition={springProductive}
								/>
							}
							{...props}
						/>
					)}
				</AnimatePresence>
			</PreviewCardPrimitive.Positioner>
		</PreviewCardPrimitive.Portal>
	);
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
