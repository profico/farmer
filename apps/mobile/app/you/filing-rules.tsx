import { useRouter } from "expo-router";

import { useFilingRules } from "../../src/api/you";
import { EmptyState, ErrorState } from "../../src/ui/components";
import { SettingsLink, SettingsSection } from "../../src/ui/settings-list";
import { ListSkeleton, YouScreen } from "../../src/you/components/you-screen";
import { useConfirmRemoveRule } from "../../src/you/confirm-delete";

/**
 * The filing rules: a meeting or a block with one of these names is filed
 * against a project and a task, instead of waiting in File your time. A
 * press opens the rule, to change where it files or to remove it. The name
 * does not change: it is what the sync matches, so a new name is a new
 * rule.
 */
export default function FilingRulesScreen() {
	const router = useRouter();
	const rules = useFilingRules();
	const remove = useConfirmRemoveRule();
	const edit = (id: string) =>
		router.push({ pathname: "/you/filing-rule", params: { id } });

	return (
		<YouScreen
			title="Filing rules"
			refreshing={rules.isRefetching}
			onRefresh={() => void rules.refetch()}
		>
			{rules.isPending ? (
				<ListSkeleton rows={3} />
			) : rules.isError ? (
				<ErrorState error={rules.error} onRetry={() => void rules.refetch()} />
			) : rules.data.length === 0 ? (
				<EmptyState
					icon="inbox"
					title="No filing rules"
					message="No rules yet. Create one when you file a meeting on the web."
				/>
			) : (
				<SettingsSection footer="A rule change applies to new entries only.">
					{rules.data.map((rule) => (
						<SettingsLink
							key={rule.id}
							title={rule.title}
							subtitle={`${rule.project.name}, ${
								rule.targetTask?.name ?? rule.task.name
							}`}
							onPress={() => edit(rule.id)}
							actions={[
								{
									label: "Edit",
									icon: "edit",
									onPress: () => edit(rule.id),
								},
								{
									label: "Remove",
									icon: "delete",
									destructive: true,
									onPress: () => remove.confirm(rule),
								},
							]}
						/>
					))}
				</SettingsSection>
			)}
		</YouScreen>
	);
}
