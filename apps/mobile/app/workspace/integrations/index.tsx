import { type GithubInstallation } from "@farmer/api-client";
import { Stack, useRouter } from "expo-router";

import { useAssistantSettings, useAccess } from "../../../src/api/capabilities";
import {
	useDisconnectGithub,
	useDisconnectSlack,
	useGithubInstallUrl,
	useGithubWorkspace,
	useMatchSlackPeople,
	useSlackInstallUrl,
	useSlackStatus,
} from "../../../src/api/workspace";
import { ErrorState } from "../../../src/ui/components";
import { showDialog } from "../../../src/ui/dialog";
import { Screen } from "../../../src/ui/screen";
import {
	SettingsLink,
	SettingsSection,
	SettingsValue,
} from "../../../src/ui/settings-list";
import { AssistantSettingsSections } from "../../../src/workspace/assistant-settings";
import {
	ActionRow,
	Badge,
	confirmDestructive,
	DetailRow,
	ListSkeleton,
	NoteRow,
	notify,
	notifyError,
} from "../../../src/workspace/components";
import { formatInstant, peopleCount } from "../../../src/workspace/format";
import {
	openInstall,
	uninstallNote,
} from "../../../src/workspace/integrations/helpers";

/** What this workspace connects to: GitHub accounts for repositories, Slack
 *  for reminders, and, when the server has it, the assistant. */
export default function WorkspaceIntegrationsScreen() {
	const github = useGithubWorkspace();
	const slack = useSlackStatus();
	const assistant = useAssistantSettings();
	const access = useAccess();
	const router = useRouter();
	return (
		<>
			<Stack.Screen options={{ title: "Integrations" }} />
			<Screen
				topInset={false}
				refreshing={github.isRefetching || slack.isRefetching}
				onRefresh={() => {
					void github.refetch();
					void slack.refetch();
				}}
			>
				<GithubSection />
				<SlackSection />
				{access.isAdmin && assistant.data?.available ? (
					<AssistantSettingsSections settings={assistant.data} />
				) : null}
				<SettingsSection
					title="Related"
					footer="Your own GitHub account and Google Calendar connect under your account, not here."
				>
					<SettingsLink
						icon="link"
						tint="teal"
						title="Your integrations"
						onPress={() => router.push("/you/integrations")}
					/>
				</SettingsSection>
			</Screen>
		</>
	);
}

function GithubSection() {
	const github = useGithubWorkspace();
	const install = useGithubInstallUrl();
	const data = github.data;

	if (github.isPending) return <ListSkeleton rows={2} />;
	if (!data) {
		return (
			<ErrorState
				error={github.error ?? new Error("GitHub did not load.")}
				onRetry={() => void github.refetch()}
			/>
		);
	}
	return (
		<>
			<SettingsSection
				title="GitHub"
				footer="Install the app on the GitHub accounts whose repositories projects can link to. Sign in to Farmer on the web in the same browser first."
			>
				{data.appConfigured ? (
					<ActionRow
						label="Install the GitHub App"
						icon="download"
						busy={install.isPending}
						onPress={() =>
							void openInstall("Could not start the GitHub install", () =>
								install.mutateAsync(),
							)
						}
					/>
				) : (
					<NoteRow>
						This server has no GitHub App, so no account can be connected.
					</NoteRow>
				)}
			</SettingsSection>
			{data.installations.map((installation) => (
				<InstallationSection
					key={installation.id}
					installation={installation}
				/>
			))}
		</>
	);
}

function InstallationSection({
	installation,
}: {
	installation: GithubInstallation;
}) {
	const disconnect = useDisconnectGithub();
	const { accountLogin } = installation;
	const run = (uninstall: boolean) =>
		disconnect.mutate(
			{ id: installation.id, uninstall },
			{
				onSuccess: ({ uninstall: outcome }) => {
					const note = uninstallNote(outcome);
					notify(
						note
							? `GitHub account disconnected. ${note}`
							: "GitHub account disconnected",
					);
				},
				onError: (error) => notifyError("Could not disconnect", error),
			},
		);
	// Two destructive choices, so the dialog has three buttons. The web
	// asks the same question with a switch.
	const ask = () =>
		showDialog(
			`Disconnect ${accountLogin}?`,
			"Linked projects stop suggesting commits. The app stays installed on GitHub unless you remove it. Removing it affects every workspace.",
			[
				{ text: "Cancel", style: "cancel" },
				{
					text: "Disconnect",
					style: "destructive",
					onPress: () => run(false),
				},
				{
					text: "Disconnect and uninstall",
					style: "destructive",
					onPress: () => run(true),
				},
			],
		);
	return (
		<SettingsSection>
			<DetailRow
				title={accountLogin}
				subtitle={`Connected ${formatInstant(installation.connectedAt)}`}
				trailing={<Badge label={installation.accountType} />}
			/>
			<ActionRow
				label={`Disconnect ${accountLogin}`}
				destructive
				busy={disconnect.isPending}
				onPress={ask}
			/>
		</SettingsSection>
	);
}

function SlackSection() {
	const router = useRouter();
	const slack = useSlackStatus();
	const install = useSlackInstallUrl();
	const disconnect = useDisconnectSlack();
	const match = useMatchSlackPeople();
	const status = slack.data;

	if (slack.isPending) return <ListSkeleton rows={3} />;
	if (!status) {
		return (
			<ErrorState
				error={slack.error ?? new Error("Slack did not load.")}
				onRetry={() => void slack.refetch()}
			/>
		);
	}
	const team = status.teamName ? ` for ${status.teamName}` : "";
	const reconnectNote =
		status.reason === "rejected"
			? `Slack refused the stored credential${team}. Add Slack again to send reminders.`
			: `The stored Slack credential${team} cannot be read. Add Slack again to send reminders.`;
	const startInstall = () =>
		void openInstall("Could not start the Slack install", () =>
			install.mutateAsync(),
		);

	return (
		<SettingsSection
			title="Slack"
			footer={
				status.needsReconnect
					? undefined
					: "Sends reminders in Slack. Sign in to Farmer on the web in the same browser first."
			}
		>
			{!status.appConfigured ? (
				<NoteRow>Slack isn't configured on this server yet.</NoteRow>
			) : null}
			{status.appConfigured && status.needsReconnect ? (
				<>
					<NoteRow>{reconnectNote}</NoteRow>
					<ActionRow
						label="Add to Slack again"
						icon="refresh"
						busy={install.isPending}
						onPress={startInstall}
					/>
				</>
			) : null}
			{status.appConfigured && !status.connected && !status.needsReconnect ? (
				<ActionRow
					label="Add to Slack"
					icon="download"
					busy={install.isPending}
					onPress={startInstall}
				/>
			) : null}
			{status.connected ? (
				<>
					<SettingsValue
						title="Connected to"
						value={status.teamName ?? "Slack"}
					/>
					{status.connectedAt ? (
						<SettingsValue
							title="Connected on"
							value={formatInstant(status.connectedAt)}
						/>
					) : null}
					<SettingsValue
						title="Matched people"
						value={String(status.mappedPeople ?? 0)}
					/>
					<SettingsLink
						icon="person"
						title="Send a test message"
						subtitle="Sends a test Slack message."
						onPress={() => router.push("/workspace/integrations/slack-test")}
					/>
					<ActionRow
						label="Match people"
						icon="refresh"
						subtitle="Matched by email. Match again if someone joined Slack later."
						busy={match.isPending}
						onPress={() =>
							match.mutate(undefined, {
								onSuccess: ({ mapped }) =>
									notify(`Matched ${peopleCount(mapped)} by email`),
								onError: (error) =>
									notifyError("Could not match people", error),
							})
						}
					/>
					<ActionRow
						label="Add to Slack again"
						icon="download"
						busy={install.isPending}
						onPress={startInstall}
					/>
					<ActionRow
						label="Disconnect Slack"
						destructive
						busy={disconnect.isPending}
						onPress={() =>
							confirmDestructive({
								title: "Disconnect Slack",
								message:
									"Stops reminders in Slack and clears the Slack account matches. The app stays installed in Slack.",
								action: "Disconnect",
								onConfirm: () =>
									disconnect.mutate(undefined, {
										onSuccess: () => notify("Slack disconnected"),
										onError: (error) =>
											notifyError("Could not disconnect", error),
									}),
							})
						}
					/>
				</>
			) : null}
		</SettingsSection>
	);
}
