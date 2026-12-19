import {
	monthReportInput,
	pingEveryoneBehindInput,
	pingPersonInput,
} from "@farmer/core/schema";
import { createServerFn } from "@tanstack/react-start";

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
// timesheet. Their own figures only, so there is nothing to scope.
export const getMyTargets = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.myTargets(context.ctx);
	});

// The caller's week and month day by day, for the graphs under the timesheet's
// target tiles. Their own figures only.
export const getMyDays = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { complianceService } = await import("@farmer/core/services");
		return complianceService.myDays(context.ctx);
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
