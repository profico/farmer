import { remindersChannelOf } from "@farmer/api-client";
import { useRouter } from "expo-router";
import { Linking } from "react-native";

import { useAccess } from "../../src/api/capabilities";
import { useTasks, useWorkspace } from "../../src/api/queries";
import {
	useFilingRules,
	useHiddenTasks,
	useNotificationSettings,
	usePushRelayEnabled,
	useUpdateNotificationSettings,
} from "../../src/api/you";
import { requestNotificationPermission } from "../../src/push/registration";
import { ErrorBanner, ErrorState } from "../../src/ui/components";
import { messageOf } from "../../src/ui/errors";
import { Inset } from "../../src/ui/screen";
import {
	SettingsChoice,
	SettingsLink,
	SettingsSection,
	SettingsSwitch,
} from "../../src/ui/settings-list";
import { DisplaySections } from "../../src/you/components/display-sections";
import { ListSkeleton, YouScreen } from "../../src/you/components/you-screen";
import { selectableTasks } from "../../src/you/tasks";

/**
 * The person's own preferences: how the app looks on this phone, then the
 * tasks they use, the reminders and the filing rules. Display comes first,
 * as on the web. The sign-in methods change in the browser, so their row
 * opens the web page.
 */
export default function PreferencesScreen() {
	const router = useRouter();
	const access = useAccess();
	const { origin, slug } = useWorkspace();
	const tasks = useTasks();
	const hidden = useHiddenTasks();
	const notifications = useNotificationSettings();
	const update = useUpdateNotificationSettings();
	const rules = useFilingRules();
	const pushRelay = usePushRelayEnabled();

	const all = tasks.data ? selectableTasks(tasks.data) : [];
	const hiddenIds = new Set(hidden.data?.taskIds);
	const offCount = all.filter((task) => hiddenIds.has(task.id)).length;
	const ruleCount = rules.data?.length ?? 0;

	// A reminder to the app needs the permission of the phone. Ask when the
	// person makes that choice, not at launch. The save does not wait for
	// the answer.
	const askForApp = () => {
		if (pushRelay) void requestNotificationPermission();
	};

	const refresh = () => {
		void tasks.refetch();
		void hidden.refetch();
		void notifications.refetch();
		void rules.refetch();
	};

	return (
		<YouScreen
			title="Preferences"
			refreshing={notifications.isRefetching}
			onRefresh={refresh}
		>
			<DisplaySections />
			<SettingsSection footer="Switched-off tasks are hidden from every task list.">
				<SettingsLink
					icon="tasks"
					tint="green"
					title="Your tasks"
					value={
						tasks.data && hidden.data
							? `${all.length - offCount} of ${all.length} on`
							: ""
					}
					onPress={() => router.push("/you/tasks")}
				/>
			</SettingsSection>

			{update.error ? (
				<Inset>
					<ErrorBanner message={messageOf(update.error) ?? ""} />
				</Inset>
			) : null}
			{notifications.isPending ? (
				<ListSkeleton rows={2} />
			) : notifications.isError ? (
				<ErrorState
					error={notifications.error}
					onRetry={() => void notifications.refetch()}
				/>
			) : (
				<>
					<SettingsSection title="Notifications">
						<SettingsSwitch
							icon="reminder"
							tint="red"
							title="Log reminders"
							subtitle="Days with no time logged"
							value={notifications.data.logReminders}
							onValueChange={(logReminders) => {
								update.mutate({ logReminders });
								if (
									logReminders &&
									remindersChannelOf(notifications.data.remindersChannel) ===
										"app"
								) {
									askForApp();
								}
							}}
						/>
					</SettingsSection>
					{/* A channel that this app does not know (a newer server)
					    is not offered: a choice here would replace it. */}
					{pushRelay &&
					remindersChannelOf(notifications.data.remindersChannel) ? (
						<SettingsSection
							title="Send reminders to"
							footer="Sent to the app if notifications are allowed, otherwise to Slack."
						>
							<SettingsChoice
								title="The app"
								selected={notifications.data.remindersChannel === "app"}
								onPress={() => {
									update.mutate({ remindersChannel: "app" });
									askForApp();
								}}
							/>
							<SettingsChoice
								title="Slack"
								selected={notifications.data.remindersChannel === "slack"}
								onPress={() => update.mutate({ remindersChannel: "slack" })}
							/>
						</SettingsSection>
					) : null}
				</>
			)}

			{ruleCount > 0 ? (
				<SettingsSection
					title="Automatic filing"
					footer="Entries with these names are filed automatically."
				>
					<SettingsLink
						icon="inbox"
						tint="blue"
						title="Filing rules"
						value={String(ruleCount)}
						onPress={() => router.push("/you/filing-rules")}
					/>
				</SettingsSection>
			) : null}

			<SettingsSection
				title="Sign-in"
				footer="Manage Google sign-in on the web."
			>
				<SettingsLink
					icon="key"
					tint="gray"
					title="Google sign-in"
					external
					onPress={() =>
						void Linking.openURL(`${origin}/${slug}/settings/preferences`)
					}
				/>
			</SettingsSection>

			<SettingsSection
				title="Devices and tokens"
				footer="Devices and API tokens. Same in every workspace."
			>
				<SettingsLink
					icon="devices"
					tint="gray"
					title="Signed-in devices"
					onPress={() => router.push("/you/devices")}
				/>
				<SettingsLink
					icon="key"
					tint="gray"
					title="API tokens"
					onPress={() => router.push("/you/api-tokens")}
				/>
			</SettingsSection>

			{access.isAdmin ? (
				<SettingsSection
					title="Related"
					footer="Reminder times for the workspace."
				>
					<SettingsLink
						icon="reminder"
						tint="red"
						title="Workspace reminders"
						onPress={() => router.push("/workspace/reminders")}
					/>
				</SettingsSection>
			) : null}
		</YouScreen>
	);
}
