import {
	monthReportInput,
	pingEveryoneBehindInput,
	pingPersonInput,
} from "@farmer/core/schema";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { orgMiddleware } from "./auth";

// The Tracking report: everyone's work + time-off against the month's hour
// fund, prorated by the working days elapsed (the one rule the reminders use
// too). Scoped by the service to the people the caller may see (§4 matrix):
// everyone for an Admin, their people and their projects for a Team Lead, the
// people on their projects for a PM, and themselves for a Member — hence
// `orgMiddleware`, not the admin one.
export const getTrackingReport = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(monthReportInput)
	.handler(async ({ data, context }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.tracking(context.ctx, data);
	});

// The caller's own week and month against the rule, for the home page and the
// timesheet, plus the days behind the timesheet's tile graphs (`dayRows`).
// Their own figures only, so there is nothing to scope.
export const getMyTargets = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.myTargetsWithDays(context.ctx);
	});

// What a working day of each month is worth for the caller. Their own figure.
export const getMyDaySeconds = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.validator(
		z.object({
			months: z.array(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)).max(3),
		}),
	)
	.handler(async ({ context, data }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.myDaySeconds(context.ctx, data.months);
	});

// The caller's month as pace against the fund, plus their hours by project,
// for the home page. Their own figures only.
export const getMyMonthPace = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.myMonthPace(context.ctx);
	});

// Who the caller may ping on Slack from the Tracking report, and when each was
// last pinged. Scoped by the service to the people the caller sees there.
export const getPingStates = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { slackService } = await import("@farmer/core/services");
		return slackService.pingStates(context.ctx);
	});

// The service checks the caller's scope, that the person is behind, and the
// 24-hour limit; this only carries the call.
export const pingPerson = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(pingPersonInput)
	.handler(async ({ data, context }) => {
		const { slackService } = await import("@farmer/core/services");
		return slackService.pingBehind(context.ctx, data.userId);
	});

// Pings each person who is behind, one by one. The service does the scope,
// cooldown and per-person failures, and returns the counts.
export const pingEveryoneBehind = createServerFn({ method: "POST" })
	.middleware([orgMiddleware])
	.validator(pingEveryoneBehindInput)
	.handler(async ({ data, context }) => {
		const { slackService } = await import("@farmer/core/services");
		return slackService.pingAllBehind(context.ctx, data);
	});
