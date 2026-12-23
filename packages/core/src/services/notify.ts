// Telling a person something.
//
// Four places sent notifications and each decided for itself who could be
// contacted, on which channels, and whether the person's preferences applied:
//
//   * the log reminder pushed, and was the only caller that checked a
//     preference at all;
//   * the (since removed) budget alert wrote its own two-channel fan-out inline, Slack then
//     push, each with a bare `.catch(() => {})`, and consulted no preference;
//   * the Slack reminders sent three different kinds of DM directly;
//   * `notifyUser(userId, payload)` took a bare user id with no organization,
//     so nothing on the push path could check membership even in principle —
//     the caller happened to be iterating members, which is not the same as the
//     rule being enforced.
//
// One function now: `notify(recipient, event)`. The recipient is always an
// (organization, user) pair, so "is this person still in this org?" is asked
// once, on every channel, instead of being a property of who happens to call.
// Which channels a kind uses, and which preference gates it, are a table — the
// place to add a channel is that table plus one adapter, not four call sites.

import { and, eq, inArray, isNotNull } from "drizzle-orm";

import { db } from "../db";
import { account, member, user } from "../db/schema/auth";
import { notificationSettings } from "../db/schema/notifications";
import { memberProfile } from "../db/schema/people";
import { reminderSettings } from "../db/schema/settings";
import { isBanned } from "../lib/ban";
import { loggableError } from "../lib/loggable-error";
import { pushRelayUrl } from "../lib/push-relay";
import { slackBlocks, slackEscape } from "../lib/slack-client";
import {
	type NotifiableDevice,
	notifiableDevices,
	sendNativeAlert,
} from "./native-push";
import { notificationsService } from "./notifications.service";
import { slackService } from "./slack.service";

/** `push` is web push to a browser, `native` is a push to the mobile app
 *  through the relay (ADR 0006), and `slack` is a Slack DM. */
export type NotifyChannel = "push" | "native" | "slack";

/** Who to tell. Always org-scoped: a notification is something an organization
 *  says to one of its members, and a person who has left is not one. */
export type NotifyRecipient = {
	organizationId: string;
	userId: string;
};

/** What to tell them. One shape for every channel: a push has two lines, Slack
 *  has one and joins them. `title` is optional because a Slack-only kind is
 *  often a single sentence with no headline to hoist — a kind whose channels
 *  include `push` must set it, since a push with no title renders as blank. */
export type NotifyEvent = {
	kind: NotifyKind;
	title?: string;
	body: string;
	/** App-relative deep link, opened when a push is clicked. */
	url?: string;
	/** Push coalescing tag — a second push with the same tag replaces the first
	 *  rather than stacking. */
	tag?: string;
	/** The words of the link under a Slack message. A push opens `url` on
	 *  click and has no use for them. */
	linkLabel?: string;
	/** Slack mrkdwn that replaces `title` and `body` on the Slack channel, for
	 *  a message that needs markup no other channel can show — a mention, say.
	 *  `title` and `body` stay the plain form, which is also what the reminder
	 *  preview shows. Whoever builds it escapes what it interpolates. */
	slack?: string;
};

/** What one channel came to: true when it delivered, false when it did not,
 *  and `"unreachable"` when it did not and no retry today can change that — a
 *  person with no Slack match, or an account Slack refuses for good. */
export type ChannelResult = boolean | "unreachable";

/** Which channels actually delivered. Callers count sends; nobody has to guess
 *  from a void return whether anything happened. */
export type NotifyOutcome = Record<NotifyChannel, ChannelResult> & {
	/** Set when the native push failed, Slack could not take the message, and
	 *  a later try can still reach the phone. A job keeps its retry open. */
	retryable?: true;
};

const CHANNELS = [
	"push",
	"native",
	"slack",
] as const satisfies readonly NotifyChannel[];

export type NotifyKind =
	| "log-reminder"
	| "compliance-nudge"
	| "month-end"
	| "admin-digest"
	| "webhook-disabled"
	| "timer-dropped"
	| "absence-synced"
	| "budget-alert"
	| "ping"
	| "test";

// The whole policy, in one table. `preference` names the column in
// `notificationSettings` that turns this kind off; null means the kind has no
// opt-out yet, and adding one is a column here plus a column there rather than
// a hunt through the jobs.
//
// `reminder` marks the four scheduled nags about a timesheet. They carry two
// extra gates (see `deliveryBlocks`): nobody archived gets one, and nobody who
// has never signed in unless the org's reminder settings say so. A kind that is
// not a reminder (the test notification) keeps the membership rule alone.
//
// `appInsteadOfSlack` marks the Slack kinds that the mobile app takes over
// (ADR 0006). For a person with a phone that allows notifications, and whose
// `remindersChannel` is "app", such a kind goes as a native push and not as a
// Slack DM. When every native push fails, that one message goes to Slack.
const KINDS = {
	"log-reminder": {
		channels: ["push", "native"],
		preference: "logReminders",
		reminder: true,
		appInsteadOfSlack: false,
	},
	"compliance-nudge": {
		channels: ["slack"],
		preference: null,
		reminder: true,
		appInsteadOfSlack: true,
	},
	"month-end": {
		channels: ["slack"],
		preference: null,
		reminder: true,
		appInsteadOfSlack: true,
	},
	"admin-digest": {
		channels: ["slack"],
		preference: null,
		reminder: true,
		appInsteadOfSlack: true,
	},
	// An outbound endpoint that stopped accepting deliveries (issue #67). Not a
	// reminder: it is a fact about the organization's plumbing, and holding it
	// back from an admin who has never signed in — which is exactly the person
	// an import created and then made an owner — would mean nobody is told.
	// Both channels, because an integration that has gone quiet is the kind of
	// thing that is noticed late.
	"webhook-disabled": {
		channels: ["slack", "push"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
	// A stopwatch nobody stopped, dropped by `jobs/timer-sweep.ts` (issues #59
	// and #43). Not a reminder: it is a thing that already happened to time the
	// person meant to log. Both channels, and neither is the promise — the
	// notice `timersService.get` returns is what reaches a person with no push
	// permission and no Slack identity. The phone gets it as well (ADR 0006).
	"timer-dropped": {
		channels: ["slack", "push", "native"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
	// The absence.io sync added or removed days off for the person
	// (`absence-io.service.ts`), once per pass. Not a reminder: time off changed
	// in the person's timesheet without them. Same three channels as
	// `timer-dropped`, and no opt-out yet.
	"absence-synced": {
		channels: ["slack", "push", "native"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
	// A project crossed 80% or 100% of its hours budget in the current window
	// (`jobs/budget-alerts.ts`). Not a reminder: it is a fact about the project,
	// and a PM who never signed in must still hear it. Same channels as
	// `timer-dropped`, and no opt-out yet.
	"budget-alert": {
		channels: ["slack", "push", "native"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
	test: {
		channels: ["slack"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
	// A person asked a colleague to track their time (`slackService.pingBehind`).
	// Not a reminder: a person chose to send it, so the reminder opt-out and the
	// other reminder gates do not apply.
	ping: {
		channels: ["slack"],
		preference: null,
		reminder: false,
		appInsteadOfSlack: false,
	},
} satisfies Record<
	NotifyKind,
	{
		channels: readonly NotifyChannel[];
		preference: "logReminders" | null;
		reminder: boolean;
		appInsteadOfSlack: boolean;
	}
>;

/** Why a person may not be told something. The first one that applies wins,
 *  in this order. */
export type DeliveryBlock =
	| "not-a-member"
	// A membership a Harvest import made that the person has not accepted
	// (`memberProfile.claimPendingSince`). For the person it is not a
	// membership yet, so every kind is held back, like `not-a-member`.
	| "claim-pending"
	| "archived"
	| "never-signed-in"
	| "opted-out";

/**
 * Who, of `userIds`, may NOT be told a `kind` by this organization, and why. A
 * person absent from the result may be told.
 *
 * `notify` asks this for one person on every send; the reminder preview
 * (`reminderSettingsService.preview`) asks it for a whole list, so "who is held
 * back" on the settings page is this function's answer and not a second copy
 * of it. A fixed number of queries, whatever the length of the list.
 */
export const deliveryBlocks = async (
	organizationId: string,
	userIds: string[],
	kind: NotifyKind,
): Promise<Map<string, DeliveryBlock>> => {
	const blocks = new Map<string, DeliveryBlock>();
	if (userIds.length === 0) return blocks;
	const policy = KINDS[kind];

	const [members, archived, signedIn, settings, optedOut] = await Promise.all([
		// The claim rides along on a left join: a person whose membership a
		// Harvest import made and who has not accepted it is not told anything
		// by this organization, whatever the kind (see `claim-pending`).
		db
			.select({
				userId: member.userId,
				claimPendingSince: memberProfile.claimPendingSince,
				banned: user.banned,
				banExpires: user.banExpires,
			})
			.from(member)
			.innerJoin(user, eq(user.id, member.userId))
			.leftJoin(
				memberProfile,
				and(
					eq(memberProfile.organizationId, member.organizationId),
					eq(memberProfile.userId, member.userId),
				),
			)
			.where(
				and(
					eq(member.organizationId, organizationId),
					inArray(member.userId, userIds),
				),
			),
		policy.reminder
			? db
					.select({ userId: memberProfile.userId })
					.from(memberProfile)
					.where(
						and(
							eq(memberProfile.organizationId, organizationId),
							inArray(memberProfile.userId, userIds),
							isNotNull(memberProfile.archivedAt),
						),
					)
			: [],
		// Signed in at least once = has an `account` row. better-auth writes one
		// on the first Google sign-in (and on a dev password signup); a person an
		// import created has a `user` and a `member` row and nothing else.
		policy.reminder
			? db
					.selectDistinct({ userId: account.userId })
					.from(account)
					.where(inArray(account.userId, userIds))
			: [],
		policy.reminder
			? db.query.reminderSettings.findFirst({
					where: eq(reminderSettings.organizationId, organizationId),
					columns: { includeNeverSignedIn: true },
				})
			: undefined,
		policy.preference
			? db
					.select({ userId: notificationSettings.userId })
					.from(notificationSettings)
					.where(
						and(
							eq(notificationSettings.organizationId, organizationId),
							inArray(notificationSettings.userId, userIds),
							eq(notificationSettings[policy.preference], false),
						),
					)
			: [],
	]);

	// A ban closes every way in, so it reads as no membership here.
	const memberIds = new Set(
		members.filter((r) => !isBanned(r)).map((r) => r.userId),
	);
	const pendingIds = new Set(
		members.filter((r) => r.claimPendingSince != null).map((r) => r.userId),
	);
	const archivedIds = new Set(archived.map((r) => r.userId));
	const signedInIds = new Set(signedIn.map((r) => r.userId));
	const optedOutIds = new Set(optedOut.map((r) => r.userId));
	// A missing row is the defaults, and the default is off.
	const includeNeverSignedIn = settings?.includeNeverSignedIn ?? false;

	for (const userId of userIds) {
		if (!memberIds.has(userId)) blocks.set(userId, "not-a-member");
		else if (pendingIds.has(userId)) blocks.set(userId, "claim-pending");
		else if (archivedIds.has(userId)) blocks.set(userId, "archived");
		else if (
			policy.reminder &&
			!includeNeverSignedIn &&
			!signedInIds.has(userId)
		) {
			blocks.set(userId, "never-signed-in");
		} else if (optedOutIds.has(userId)) blocks.set(userId, "opted-out");
	}
	return blocks;
};

/** A way of reaching someone. Returns whether it delivered (see
 *  `ChannelResult`); it never throws, because a dead push endpoint or an
 *  uninstalled Slack app must not fail the decision that triggered the
 *  notification. */
export type NotifyAdapter = (
	to: NotifyRecipient,
	event: NotifyEvent,
	/** The phones that `notify` read already, for the native channel. */
	devices?: NotifiableDevice[],
) => Promise<ChannelResult>;

const pushAdapter: NotifyAdapter = async (to, event) => {
	await notificationsService.sendPush(to.userId, {
		title: event.title ?? "Farmer",
		body: event.body,
		url: event.url,
		tag: event.tag,
	});
	// The push transport prunes dead endpoints and swallows the rest, so it can
	// report that it ran but not how many devices woke up. Reporting "sent"
	// here would be a claim it cannot support.
	return true;
};

/** The Slack text of an event: the title in bold on its own line, the body
 *  under it. It is the section of the blocks and the plain fallback for
 *  notifications and screen readers. The link is not in it: the button
 *  carries the link, and a second copy in the text would show twice. */
export const slackText = (event: NotifyEvent): string =>
	event.slack ??
	(event.title
		? `*${slackEscape(event.title)}*\n${slackEscape(event.body)}`
		: slackEscape(event.body));

/** The deep link is the point — the push channel always had it, and a DM that
 *  says "a few minutes now" with no way to get there asked the reader to go
 *  and find the page. */
export const slackEventBlocks = (event: NotifyEvent) =>
	slackBlocks(
		slackText(event),
		event.url
			? { path: event.url, label: event.linkLabel ?? "Open Farmer" }
			: undefined,
	);

const slackAdapter: NotifyAdapter = (to, event) =>
	slackService.sendDm(
		to.organizationId,
		to.userId,
		slackText(event),
		slackEventBlocks(event),
	);

// The transport reads no database while `PUSH_RELAY_ENABLED` is off, and
// answers false for a person with no phone that allows notifications.
const nativeAdapter: NotifyAdapter = (to, event, devices) =>
	sendNativeAlert(
		to.userId,
		{
			kind: event.kind,
			title: event.title ?? "Farmer",
			body: event.body,
			url: event.url,
		},
		devices,
	);

const REAL_ADAPTERS = {
	push: pushAdapter,
	native: nativeAdapter,
	slack: slackAdapter,
} satisfies Record<NotifyChannel, NotifyAdapter>;

let adapters = { ...REAL_ADAPTERS };

/** Substitute the wire in tests — the same seam `services/ports.ts` puts in
 *  front of Google Calendar and GitHub. Pass nothing to restore the real ones. */
export const setNotifyAdaptersForTests = (
	overrides?: Partial<Record<NotifyChannel, NotifyAdapter>>,
): void => {
	adapters = { ...REAL_ADAPTERS, ...overrides };
};

const NOTHING_SENT = {
	push: false,
	native: false,
	slack: false,
} satisfies NotifyOutcome;

/** The phones that take this person's Slack kinds: the relay is on, the
 *  person did not ask for Slack, and a phone of theirs allows
 *  notifications. The list is empty when the app does not take them. The
 *  relay check comes first, so a server with push off reads nothing more. */
const appPhonesForSlackKinds = async (
	to: NotifyRecipient,
): Promise<NotifiableDevice[]> => {
	if (!pushRelayUrl()) return [];
	const settings = await notificationsService.settingsFor(
		to.organizationId,
		to.userId,
	);
	if (settings.remindersChannel === "slack") return [];
	return notifiableDevices(to.userId);
};

type AttemptChannel = (
	channel: NotifyChannel,
	devices?: NotifiableDevice[],
) => Promise<ChannelResult>;

/** The app instead of Slack, and Slack again for this one message when every
 *  push to the person failed. With `appOnly`, Slack is not tried. */
const sendToApp = async (
	attempt: AttemptChannel,
	appPhones: NotifiableDevice[],
	appOnly: boolean,
): Promise<NotifyOutcome> => {
	const native = await attempt("native", appPhones);
	if (native === true) return { ...NOTHING_SENT, native };
	const slack = appOnly ? false : await attempt("slack");
	// The native push failed, and the failure may be only a relay error or a
	// timeout. "No Slack match" then does not close the matter: a retry can
	// still reach the phone. A timeout is ambiguous (the push may have
	// arrived), so that retry may send a duplicate. `retryable` tells the
	// job to keep the retry open.
	const outcome: NotifyOutcome = {
		...NOTHING_SENT,
		native,
		slack: slack === "unreachable" ? false : slack,
	};
	if (slack !== true) outcome.retryable = true;
	return outcome;
};

/** Whether the app takes the Slack kinds for this person: the relay is on,
 *  the person did not ask for Slack, and a phone allows notifications. */
export const reachableByApp = async (to: NotifyRecipient): Promise<boolean> =>
	(await appPhonesForSlackKinds(to)).length > 0;

/** How `notify` sends. `appOnly` is for a workspace with no Slack: a Slack
 *  kind then goes to the app or nowhere, and Slack is never tried. */
export type NotifyOptions = { appOnly?: boolean };

/**
 * Tell one member of one organization one thing.
 *
 * Never throws: a notification is a side effect of a decision that has already
 * been made, and a failed send must not undo it. The return value says what
 * actually went out.
 */
export const notify = async (
	to: NotifyRecipient,
	event: NotifyEvent,
	options: NotifyOptions = {},
): Promise<NotifyOutcome> => {
	const kind = KINDS[event.kind];

	// Membership, on every channel — the check the old push path could not
	// make, since it was handed a user id with no organization attached — then
	// the reminder gates and the person's own preference.
	const blocks = await deliveryBlocks(
		to.organizationId,
		[to.userId],
		event.kind,
	);
	if (blocks.has(to.userId)) return { ...NOTHING_SENT };

	const attempt = async (
		channel: NotifyChannel,
		devices?: NotifiableDevice[],
	): Promise<ChannelResult> => {
		try {
			return await adapters[channel](to, event, devices);
		} catch (error) {
			console.error("[notify] channel failed", {
				channel,
				kind: event.kind,
				organizationId: to.organizationId,
				userId: to.userId,
				error: loggableError(error),
			});
			return false;
		}
	};

	// The app instead of Slack, and Slack again for this one message when
	// every push to the person failed.
	let appPhones: NotifiableDevice[] = [];
	try {
		if (kind.appInsteadOfSlack) appPhones = await appPhonesForSlackKinds(to);
	} catch (error) {
		console.error("[notify] could not choose the channel", {
			kind: event.kind,
			organizationId: to.organizationId,
			userId: to.userId,
			error: loggableError(error),
		});
	}
	if (options.appOnly && appPhones.length === 0) return { ...NOTHING_SENT };
	if (appPhones.length > 0) {
		return sendToApp(attempt, appPhones, options.appOnly === true);
	}

	const results = await Promise.all(
		kind.channels.map(
			async (channel) => [channel, await attempt(channel)] as const,
		),
	);

	return { ...NOTHING_SENT, ...Object.fromEntries(results) };
};

/** Whether anything at all reached the person — what the jobs count. */
export const wasDelivered = (outcome: NotifyOutcome): boolean =>
	CHANNELS.some((channel) => outcome[channel] === true);

/** Whether nothing reached the person and a channel said no retry today can
 *  change that — what tells the Slack job to keep its claim rather than try
 *  again next tick. */
export const wasUnreachable = (outcome: NotifyOutcome): boolean =>
	!wasDelivered(outcome) &&
	outcome.retryable !== true &&
	CHANNELS.some((channel) => outcome[channel] === "unreachable");
