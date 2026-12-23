import { CheckIcon } from "@phosphor-icons/react";
import { usePostHog } from "@posthog/react";
import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

import { AuthSplitPanel } from "#/components/auth-split-panel.tsx";
import { AuthHead, OrgMark } from "#/components/site/auth-parts.tsx";
import { authClient } from "#/lib/auth-client.ts";
import { disablePushBeforeSignOut } from "#/lib/push.ts";
import { forgetEntered } from "#/queries/entered.ts";
import { getSession } from "#/server/auth.ts";
import { listMyPendingInvitations } from "#/server/organization.ts";

export const Route = createFileRoute("/accept-invite/$invitationId")({
	validateSearch: z.object({
		email: z.string().optional(),
		org: z.string().optional(),
		orgSlug: z.string().optional(),
		role: z.string().optional(),
	}),
	// A signed-in person is shown the stored invitation, not the link's `org`,
	// `role` and `email`.
	beforeLoad: async ({ params }) => {
		const session = await getSession();
		const pending = session ? await listMyPendingInvitations() : [];
		const invitation = pending.find((row) => row.id === params.invitationId);
		return { session, invitation };
	},
	component: AcceptInvitePage,
});

function AcceptInvitePage() {
	const { invitationId } = Route.useParams();
	const { email, org, orgSlug, role } = Route.useSearch();
	const { session, invitation } = Route.useRouteContext();
	const navigate = useNavigate();
	const posthog = usePostHog();
	const queryClient = useQueryClient();
	const [accepting, setAccepting] = useState(false);

	const redirectTarget = `/accept-invite/${invitationId}`;
	// Forwarded as `/login`'s own search params (not appended to
	// `redirectTarget` itself — TanStack Router's `to` is a bare pathname, it
	// doesn't parse a "?query" suffix out of a plain string) so this page can
	// still render its context once the visitor lands back here post-auth.
	const inviteContext = { email, org, orgSlug, role };

	const unavailable = !!session && !invitation;

	const handleAccept = async () => {
		setAccepting(true);
		const { error } = await authClient.organization.acceptInvitation({
			invitationId,
		});
		if (error) {
			setAccepting(false);
			toast.error(error.message ?? "Could not accept invitation");
			return;
		}
		// Straight into the joined workspace. `/_` sends a person with a second
		// workspace to the chooser instead.
		const { data } = await authClient.organization.list();
		const joined = data?.find((row) => row.id === invitation?.organizationId);
		await navigate({
			to: "/$orgSlug",
			params: { orgSlug: joined?.slug ?? "_" },
		});
	};

	const handleSignOutAndSwitch = async () => {
		await disablePushBeforeSignOut();
		await authClient.signOut();
		forgetEntered(queryClient);
		posthog.reset();
		await navigate({
			to: "/login",
			search: { redirect: redirectTarget, ...inviteContext },
		});
	};

	// Signed out, only the link can name the workspace.
	const named = session ? invitation?.organizationName : org;
	const orgName = named ?? "the workspace";
	const who = session
		? { label: "Signed in as", value: session.user.email }
		: email
			? { label: "Invited as", value: email }
			: null;

	return (
		<AuthSplitPanel>
			{unavailable ? (
				<AuthHead title="Invitation not found" />
			) : (
				<AuthHead title="You've been invited">
					You're invited to track time in{" "}
					{named ? <b>{named}</b> : "a workspace"}.
				</AuthHead>
			)}

			{unavailable ? (
				<div className="fm-auth-actions">
					<p className="fm-auth-note">
						No open invitation for{" "}
						<b className="fm-auth-strong">{session.user.email}</b>.
					</p>
					<button
						type="button"
						className="fm-btn fm-btn-outline fm-btn-block"
						onClick={handleSignOutAndSwitch}
					>
						Sign out and use a different account
					</button>
				</div>
			) : (
				<div className="fm-auth-list">
					<div className="fm-auth-org-card-head">
						<OrgMark name={orgName} size="lg" />
						<div className="fm-auth-org-card-name">{orgName}</div>
					</div>
					<div className="fm-auth-facts" data-single={who ? undefined : ""}>
						<div>
							<div className="fm-auth-fact-label">Role</div>
							{roleLabel(session ? invitation?.role : role)}
						</div>
						{who ? (
							<div>
								<div className="fm-auth-fact-label">{who.label}</div>
								{who.value}
							</div>
						) : null}
					</div>
				</div>
			)}

			<div className="fm-auth-row">
				{/* One button, because signing in with a provider also signs up: a
				    first-time invitee gets an account on the way through. */}
				{!session ? (
					<Link
						to="/login"
						search={{ redirect: redirectTarget, ...inviteContext }}
						className="fm-btn fm-auth-grow"
					>
						Sign in to accept
					</Link>
				) : null}
				{invitation ? (
					<button
						type="button"
						className="fm-btn fm-auth-grow"
						onClick={handleAccept}
						disabled={accepting}
					>
						<CheckIcon size={16} aria-hidden />
						Accept and open {orgName}
					</button>
				) : null}
				<Link
					to="/$orgSlug"
					params={{ orgSlug: "_" }}
					className={
						unavailable
							? "fm-btn fm-btn-outline fm-auth-grow"
							: "fm-btn fm-btn-outline"
					}
				>
					Cancel
				</Link>
			</div>
		</AuthSplitPanel>
	);
}

/** "member" → "Member": the role as a person reads it. */
const roleLabel = (role: string | null | undefined) => {
	const value = role ?? "member";
	return value.charAt(0).toUpperCase() + value.slice(1);
};
