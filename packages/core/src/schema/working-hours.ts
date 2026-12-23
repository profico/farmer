import { z } from "zod";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:mm");
// "24:00" is the end of the day, so only an end can be it.
const endOfDay = z
	.string()
	.regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "Expected HH:mm");

export const upsertWorkingHoursDayInput = z.object({
	dayOfWeek: z.number().int().min(0).max(6),
	enabled: z.boolean(),
	startTime: hhmm.optional(),
	endTime: endOfDay.optional(),
});
export type UpsertWorkingHoursDayInput = z.infer<
	typeof upsertWorkingHoursDayInput
>;
