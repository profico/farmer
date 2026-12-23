import { and, eq, sql } from "drizzle-orm";

import { db } from "../db";
import { invitation, member, user } from "../db/schema/auth";
import type { InviteMemberInput, SetMemberRoleInput } from "../schema/members";
import { AccessError } from "../services/access.service";
import { requireAdmin } from "../services/context";
import { isOnlyActiveOwner, membersService } from "../services/members.service";
import type { Ctx } from "../services/types";
import { auth } from "./index";
import { viaBetterAuth } from "./via-better-auth";

/**
 * Member management for the REST API: invite, resend, cancel, change a role
 * and remove a person.
 *
 * better-auth owns these writes. Each one goes through its endpoint, so its
 * own permission check runs, and its `organizationHooks` write the audit row
 * and send the invitation email (see `organization()` in `./index.ts`). Never
 * write these rows here: a second writer has a second idea of who may write.
 *
 * `headers` must name a session of the caller: the browser's own headers, or
 * a cookie from `sessionCookieHeader`. A REST route passes a function that
 * makes them (`ApiCaller.sessionHeaders`), because an API token has no
 * session and that function refuses it. Each function here calls it only
 * after its own checks, so a caller who is not an admin hears that, and
 * not that an API token cannot do this.
 *
 * Each function checks the admin role first, the same check as
 * `orgAdminMiddleware` in the web app. The self and owner checks are the ones
 * that the People page makes in the browser (it hides the controls), made
 * here because a REST caller has no page.
 */

/** The membership rows of `userId` in the caller's organization. Nothing
 *  keeps it to one row, so each write here acts on all of them. */
const membershipsOf = async (ctx: Ctx, userId: string) => {
	const rows = await db.query.member.findMany({
		where: and(
			eq(member.organizationId, ctx.organizationId),
			eq(member.userId, userId),
		),
		columns: { id: true, role: true },
	});
	if (rows.length === 0) throw new Error("Person not found");
	return rows;
};

/** A removal also ends the invitations that are still pending. */
const cancelInvitationsOf = async (
	ctx: Ctx,
	headers: Headers,
	userId: string,
) => {
	const rows = await db
		.select({ id: invitation.id })
		.from(invitation)
		.innerJoin(user, sql`lower(${user.email}) = lower(${invitation.email})`)
		.where(
			and(
				eq(user.id, userId),
				eq(invitation.organizationId, ctx.organizationId),
				eq(invitation.status, "pending"),
			),
		);
	for (const { id: invitationId } of rows) {
		await viaBetterAuth(() =>
			auth.api.cancelInvitation({ body: { invitationId }, headers }),
		);
	}
};

/** The caller's session headers, or a function that makes them (and can
 *  refuse an API token). */
export type SessionHeaders = Headers | (() => Promise<Headers>);

const headersOf = async (source: SessionHeaders): Promise<Headers> =>
	source instanceof Headers ? source : source();

export const memberAdmin = {
	invite: async (
		ctx: Ctx,
		sessionHeaders: SessionHeaders,
		input: InviteMemberInput,
	) => {
		await requireAdmin(ctx);
		const headers = await headersOf(sessionHeaders);
		return viaBetterAuth(() =>
			auth.api.createInvitation({
				body: {
					email: input.email,
					role: input.role,
					organizationId: ctx.organizationId,
				},
				headers,
			}),
		);
	},

	/** better-auth's own resend: `createInvitation` with `resend: true` moves
	 *  the expiry forward and sends the email and the Slack message again. It
	 *  takes the address, so the id is resolved first, inside this org. */
	resend: async (
		ctx: Ctx,
		sessionHeaders: SessionHeaders,
		invitationId: string,
	) => {
		await requireAdmin(ctx);
		const pending = await membersService.pendingInvitation(ctx, invitationId);
		if (!pending) throw new Error("This invitation is no longer pending.");
		const headers = await headersOf(sessionHeaders);
		return viaBetterAuth(() =>
			auth.api.createInvitation({
				body: {
					email: pending.email,
					role: pending.role,
					organizationId: ctx.organizationId,
					resend: true,
				},
				headers,
			}),
		);
	},

	/** Only a pending invitation of this org. An id from another org is the
	 *  same 404 as an id that does not exist. */
	cancel: async (
		ctx: Ctx,
		sessionHeaders: SessionHeaders,
		invitationId: string,
	) => {
		await requireAdmin(ctx);
		const pending = await membersService.pendingInvitation(ctx, invitationId);
		if (!pending) throw new Error("Invitation not found");
		const headers = await headersOf(sessionHeaders);
		await viaBetterAuth(() =>
			auth.api.cancelInvitation({ body: { invitationId }, headers }),
		);
	},

	setRole: async (
		ctx: Ctx,
		sessionHeaders: SessionHeaders,
		input: SetMemberRoleInput,
	) => {
		await requireAdmin(ctx);
		if (input.userId === ctx.userId) {
			throw new AccessError("You cannot change your own role");
		}
		const targets = await membershipsOf(ctx, input.userId);
		if (targets.some((target) => target.role === "owner")) {
			throw new AccessError("You cannot change the owner's role");
		}
		const headers = await headersOf(sessionHeaders);
		for (const target of targets) {
			await viaBetterAuth(() =>
				auth.api.updateMemberRole({
					body: {
						memberId: target.id,
						role: input.role,
						organizationId: ctx.organizationId,
					},
					headers,
				}),
			);
		}
	},

	/** Removes the membership and the pending invitations to that address,
	 *  then what must not outlive them (`releaseRemoved`). */
	remove: async (ctx: Ctx, sessionHeaders: SessionHeaders, userId: string) => {
		await requireAdmin(ctx);
		if (userId === ctx.userId) {
			throw new AccessError("You cannot remove yourself");
		}
		const targets = await membershipsOf(ctx, userId);
		if (await isOnlyActiveOwner(ctx, userId)) {
			throw new AccessError("You cannot remove the only owner");
		}
		const headers = await headersOf(sessionHeaders);
		// First: a failure here leaves the member, so the removal can run again.
		await cancelInvitationsOf(ctx, headers, userId);
		for (const target of targets) {
			await viaBetterAuth(() =>
				auth.api.removeMember({
					body: {
						memberIdOrEmail: target.id,
						organizationId: ctx.organizationId,
					},
					headers,
				}),
			);
		}
		await membersService.releaseRemoved(ctx, userId);
	},
};
