import { z } from "zod";

import { dayKeySchema } from "./day-key";

// The key is write-only: it goes in here and is never returned.
export const connectAbsenceIoInput = z.object({
	keyId: z.string().trim().min(1).max(200),
	key: z.string().trim().min(1).max(500),
});
export type ConnectAbsenceIoInput = z.infer<typeof connectAbsenceIoInput>;

export const updateAbsenceIoReasonsInput = z.object({
	reasons: z
		.array(
			z.object({
				reasonId: z.string().min(1).max(100),
				// Null is Skip.
				taskId: z.string().uuid().nullable(),
				note: z.string().trim().max(500).default(""),
			}),
		)
		.max(200),
});
export type UpdateAbsenceIoReasonsInput = z.infer<
	typeof updateAbsenceIoReasonsInput
>;

/** `confirm` lets a pass through that the mass-removal guard stopped. */
export const syncAbsenceIoInput = z.object({
	confirm: z.boolean().default(false),
});
export type SyncAbsenceIoInput = z.infer<typeof syncAbsenceIoInput>;

export const updateAbsenceIoSettingsInput = z.object({
	syncStart: dayKeySchema.optional(),
	manualMode: z.enum(["redirect", "allowed"]).optional(),
	holidaySource: z.enum(["farmer", "absence_io"]).optional(),
});
export type UpdateAbsenceIoSettingsInput = z.infer<
	typeof updateAbsenceIoSettingsInput
>;
