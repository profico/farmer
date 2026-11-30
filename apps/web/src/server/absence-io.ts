import {
	connectAbsenceIoInput,
	syncAbsenceIoInput,
	updateAbsenceIoReasonsInput,
	updateAbsenceIoSettingsInput,
} from "@farmer/core/schema";
import { createServerFn } from "@tanstack/react-start";

import { orgAdminMiddleware, orgMiddleware } from "./auth";

// The key goes in through `connectAbsenceIo` and never comes back: `status`
// answers only its hint.

/** For any member: the Book time off screen and the timesheet read it. */
export const getAbsenceIoPolicy = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.policy(context.ctx);
	});

export const getAbsenceIoStatus = createServerFn({ method: "GET" })
	.middleware([orgAdminMiddleware])
	.handler(async ({ context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.status(context.ctx);
	});

export const connectAbsenceIo = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.validator(connectAbsenceIoInput)
	.handler(async ({ data, context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.connect(context.ctx, data);
	});

export const disconnectAbsenceIo = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.handler(async ({ context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.disconnect(context.ctx);
	});

export const refreshAbsenceIoReasons = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.handler(async ({ context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.refreshReasons(context.ctx);
	});

export const updateAbsenceIoReasons = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.validator(updateAbsenceIoReasonsInput)
	.handler(async ({ data, context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		await absenceIoService.updateReasonMap(context.ctx, data);
	});

export const updateAbsenceIoSettings = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.validator(updateAbsenceIoSettingsInput)
	.handler(async ({ data, context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		await absenceIoService.updateSettings(context.ctx, data);
	});

export const previewAbsenceIo = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.handler(async ({ context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.preview(context.ctx);
	});

export const syncAbsenceIoNow = createServerFn({ method: "POST" })
	.middleware([orgAdminMiddleware])
	.validator(syncAbsenceIoInput)
	.handler(async ({ data, context }) => {
		const { absenceIoService } = await import("@farmer/core/services");
		return absenceIoService.syncNow(context.ctx, { confirm: data.confirm });
	});
