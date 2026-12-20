import {
	BellIcon,
	BuildingsIcon,
	CalendarHeartIcon,
	CaretLeftIcon,
	EnvelopeSimpleIcon,
	GearSixIcon,
	HardDrivesIcon,
	HashIcon,
	PlugIcon,
	PlugsConnectedIcon,
	PuzzlePieceIcon,
	ShieldCheckIcon,
	SignInIcon,
	SparkleIcon,
	TagIcon,
	ToggleRightIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { Link } from "@tanstack/react-router";

import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import {
	CLIENTS_ITEM,
	MY_SCHEDULE_ITEM,
	type NavItem,
	PEOPLE_ITEM,
	RECURRING_BLOCKS_ITEM,
	SETTINGS_ITEM,
	WEBHOOKS_ITEM,
} from "#/lib/nav-items.ts";

/**
 * The one catalogue of settings pages, read by both surfaces that list them.
 *
 * The hub (`routes/$orgSlug/settings/index.tsx`) draws every row of it with its
 * description; the sidebar draws the sub-menu under the Settings row from the
 * same array, in the same groups and the same order. Spelled out twice, the two
 * lists drift the first time a page is added — which reads on screen as a
 * settings page you can reach from the index and not from the menu beside it.
 */
export type SettingsAudience = {
	isAdmin: boolean;
	/** A Team Lead or PM on any project, or an admin. */
	canManageClients: boolean;
	/** `user.role`, not a workspace role — whoever operates the deployment. */
	isPlatformAdmin: boolean;
};

export type SettingsEntry = {
	item: NavItem;
	/** Which of the hub's three sections the row belongs to. */
	group: "account" | "workspace" | "infrastructure";
	description: string;
	show: (audience: SettingsAudience) => boolean;
};

const always = () => true;

export const SETTINGS_ENTRIES: SettingsEntry[] = [
	{
		item: {
			label: "Preferences",
			to: "/$orgSlug/settings/preferences",
			icon: GearSixIcon,
		},
		group: "account",
		description: "Appearance, tasks, notifications, sign-in",
		show: always,
	},
	{
		item: MY_SCHEDULE_ITEM,
		group: "account",
		description: "Your working hours",
		show: always,
	},
	{
		item: RECURRING_BLOCKS_ITEM,
		group: "account",
		description: "Weekly repeating time",
		show: always,
	},
	{
		item: {
			label: "Integrations",
			to: "/$orgSlug/settings/integrations",
			icon: PlugIcon,
		},
		group: "account",
		description: "GitHub and Google Calendar",
		show: always,
	},
	{
		item: {
			label: "Organization",
			to: "/$orgSlug/settings/organization",
			icon: BuildingsIcon,
		},
		group: "workspace",
		description: "Name, logo, timezone, country and the automation lock date.",
		show: (audience) => audience.isAdmin,
	},
	{
		item: CLIENTS_ITEM,
		group: "workspace",
		description: "The companies your projects are billed to.",
		show: (audience) => audience.canManageClients,
	},
	{
		item: PEOPLE_ITEM,
		group: "workspace",
		description: "Invite people, set their role and their person type.",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Tasks",
			to: "/$orgSlug/settings/tasks",
			icon: TagIcon,
		},
		group: "workspace",
		description: "Tasks and absence tasks",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Hour fund",
			to: "/$orgSlug/settings/hour-fund",
			icon: HashIcon,
		},
		group: "workspace",
		description: "Expected monthly hours per person",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Reminders",
			to: "/$orgSlug/settings/reminders",
			icon: BellIcon,
		},
		group: "workspace",
		description: "Reminders and digests: when and to whom",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Integrations",
			to: "/$orgSlug/settings/workspace-integrations",
			icon: PlugsConnectedIcon,
		},
		group: "workspace",
		description: "GitHub and Slack",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "AI",
			to: "/$orgSlug/settings/ai",
			icon: SparkleIcon,
		},
		group: "workspace",
		description: "Assistant key, model, rules and cost",
		show: (audience) => audience.isAdmin,
	},
	{
		item: WEBHOOKS_ITEM,
		group: "workspace",
		description: "Send this workspace's events to another system.",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Import",
			to: "/$orgSlug/settings/import",
			icon: UploadSimpleIcon,
		},
		group: "workspace",
		description:
			"Bring clients, projects, people and time in from Harvest's CSV exports.",
		show: (audience) => audience.isAdmin,
	},
	{
		item: {
			label: "Holidays",
			to: "/$orgSlug/settings/holidays",
			icon: CalendarHeartIcon,
		},
		group: "workspace",
		description: "The public holidays this workspace observes.",
		show: always,
	},
	// The deployment's own settings, which are not this workspace's. Its own
	// group rather than a row under Workspace, because the data behind it is the
	// instance's — `user.role`, and the `instance_setting` rows, one value for
	// the whole deployment — and most people never see the group at all. The
	// five configuration pages after Platform admins are issue #75's, one per
	// section of `INSTANCE_SETTINGS`, and live under `settings/instance/`.
	{
		item: {
			label: "Platform admins",
			to: "/$orgSlug/settings/platform-admins",
			icon: ShieldCheckIcon,
		},
		group: "infrastructure",
		description: "Admins and impersonation",
		show: (audience) => audience.isPlatformAdmin,
	},
	{
		item: {
			label: "Sign-in",
			to: "/$orgSlug/settings/instance/sign-in",
			icon: SignInIcon,
		},
		group: "infrastructure",
		description: "Sign-up rules, Google and OpenID Connect",
		show: (audience) => audience.isPlatformAdmin,
	},
	{
		item: {
			label: "Email",
			to: "/$orgSlug/settings/instance/email",
			icon: EnvelopeSimpleIcon,
		},
		group: "infrastructure",
		description: "How invitations and reminders are sent: Resend or SMTP.",
		show: (audience) => audience.isPlatformAdmin,
	},
	{
		item: {
			label: "Storage",
			to: "/$orgSlug/settings/instance/storage",
			icon: HardDrivesIcon,
		},
		group: "infrastructure",
		description: "The S3-compatible store that holds uploaded files.",
		show: (audience) => audience.isPlatformAdmin,
	},
	{
		item: {
			label: "Integration apps",
			to: "/$orgSlug/settings/instance/integrations",
			icon: PuzzlePieceIcon,
		},
		group: "infrastructure",
		description: "GitHub and Slack apps for all workspaces",
		show: (audience) => audience.isPlatformAdmin,
	},
	{
		item: {
			label: "Features",
			to: "/$orgSlug/settings/instance/features",
			icon: ToggleRightIcon,
		},
		group: "infrastructure",
		description: "Assistant, MCP, CLI, web push and PostHog switches",
		show: (audience) => audience.isPlatformAdmin,
	},
];

/** The rows this reader may open, in the hub's order. */
export const settingsEntriesFor = (
	audience: SettingsAudience,
): SettingsEntry[] => SETTINGS_ENTRIES.filter((entry) => entry.show(audience));

/** Every settings page this reader may open, flat — what the sidebar matches a
 *  path against to decide which sub-row is lit. */
export const settingsSubNavItems = (audience: SettingsAudience): NavItem[] =>
	settingsEntriesFor(audience).map((entry) => entry.item);

/** The label each of the hub's three sections carries, on both surfaces. */
export const SETTINGS_GROUP_LABEL = {
	account: "Account",
	workspace: "Workspace",
	infrastructure: "Infrastructure",
} as const;

/**
 * The sidebar's sub-menu, in the hub's own groups and the hub's own order.
 *
 * It used to be "every settings page that has no nav row of its own" — a rule
 * about the code rather than a group a person recognises, and it left My
 * schedule, Recurring blocks, Clients and People out of the menu because they
 * ALSO sat at the top level, in a different order under different headings.
 * Those four moved in with the rest (see `lib/nav-items.ts`), so one catalogue
 * now drives both surfaces and every settings page is one click from any other.
 *
 * An empty group is dropped rather than drawn as a heading over nothing.
 */
export const settingsNavGroups = (
	audience: SettingsAudience,
): {
	key: "account" | "workspace" | "infrastructure";
	label: string;
	items: NavItem[];
}[] => {
	const entries = settingsEntriesFor(audience);
	return (["account", "workspace", "infrastructure"] as const)
		.map((key) => ({
			key,
			label: SETTINGS_GROUP_LABEL[key],
			items: entries
				.filter((entry) => entry.group === key)
				.map((entry) => entry.item),
		}))
		.filter((group) => group.items.length > 0);
};

/**
 * The way back up, in the one place every settings page already has a line of
 * its own: the eyebrow over the title.
 *
 * A settings page reached from the hub had no route back to it. The sidebar's
 * Settings row is the way on a desktop, but it is lit while you stand on one of
 * its children, and a lit row reads as "you are here" rather than as a control.
 * A phone had nothing at all — no sidebar, and the tab bar's More sheet lists
 * the hub two taps away.
 *
 * It is the whole eyebrow: a static section name beside it ("Workspace")
 * only repeated what the hub already said.
 *
 * `back` is the row one level up, and the hub is only the default: a settings
 * page that has a page of its own beneath it (an endpoint under Webhooks) hands
 * in its own parent, so the caret, the target and the geometry stay one
 * definition. The endpoint page carried a hand-written copy of these classes
 * with the caret left off, which is how that page ended up with an eyebrow that
 * read as a label and led nowhere.
 */
export function SettingsEyebrow({ back = SETTINGS_ITEM }: { back?: NavItem }) {
	const orgSlug = useOrgSlug();
	return (
		<Link
			to={back.to}
			params={{ orgSlug }}
			// The negative margins buy a real target without moving anything: the
			// link is one 13px line of text, and on a phone it is the ONLY way out
			// of a settings page. `-my-3` pairs with `py-3` so the eyebrow row
			// keeps the height every other screen's does.
			// Muted, so the hover has somewhere to go: the eyebrow is full ink.
			className="-my-3 -ml-1 flex w-fit items-center gap-1 py-3 pr-1 pl-1 text-muted-foreground transition-colors duration-(--dur-fast) hover:text-foreground"
		>
			{/* Nudged up off the flex centre. `items-center` centres the glyph on
			    the LINE BOX, but the label is read as centred on its cap height,
			    which sits higher. */}
			<CaretLeftIcon weight="bold" className="-mt-px size-2.5" />
			{back.label}
		</Link>
	);
}
