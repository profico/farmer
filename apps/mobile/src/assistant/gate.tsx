import type { ReactNode } from "react";

import { useAssistantSettings } from "../api/capabilities";
import { EmptyState, ErrorState, Skeleton } from "../ui/components";
import { Inset } from "../ui/screen";

/** True when the assistant can answer: the same checks as
 *  `AssistantGate`. A control that starts a conversation shows only then. */
export function useAssistantReady(): boolean {
	const settings = useAssistantSettings();
	const data = settings.data;
	return (
		data !== undefined &&
		data.available &&
		!data.keyUnreadable &&
		data.configured &&
		data.enabled
	);
}

/**
 * Shows the chat only when it can answer. Each state has its own sentence,
 * as on the web: the assistant switched off on
 * the deployment, a key that does not decrypt, no key, and a pause.
 */
export function AssistantGate({ children }: { children: ReactNode }) {
	const settings = useAssistantSettings();

	if (settings.error) {
		return (
			<ErrorState
				error={settings.error}
				onRetry={() => void settings.refetch()}
			/>
		);
	}
	const data = settings.data;
	if (!data) {
		return (
			<Inset>
				<Skeleton height={72} />
				<Skeleton height={72} />
			</Inset>
		);
	}
	if (!data.available) {
		return (
			<EmptyState
				icon="assistant"
				title="The assistant is off on this server"
				message="Turned off by the server administrator."
			/>
		);
	}
	if (data.keyUnreadable) {
		return (
			<EmptyState
				icon="assistant"
				title="The assistant needs to be connected again"
				message="The stored OpenRouter key cannot be read. An admin can paste it again."
			/>
		);
	}
	if (!data.configured) {
		return (
			<EmptyState
				icon="assistant"
				title="The assistant is not connected"
				message="An admin can connect OpenRouter."
			/>
		);
	}
	if (!data.enabled) {
		return (
			<EmptyState
				icon="assistant"
				title="The assistant is paused"
				message="Paused by an admin."
			/>
		);
	}
	return children;
}
