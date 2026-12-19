import { z } from "zod";

import { isValidDayKey } from "../lib/time";

/** yyyy-MM-01, the first day of a month. */
export const monthStartSchema = z
	.string()
	.regex(/^\d{4}-\d{2}-01$/, "Expected yyyy-MM-01")
	.refine(isValidDayKey, "Use a real month");

const shareFields = {
	projectId: z.uuid(),
	userId: z.string().min(1),
	month: monthStartSchema,
};

// A fixed share needs a number. A flexible share may carry the number of its
// own month.
export const setProjectShareInput = z
	.object({
		...shareFields,
		sharePct: z.number().int().min(0).max(100).nullable(),
		flexible: z.boolean(),
	})
	.refine((d) => d.flexible || d.sharePct !== null, {
		path: ["sharePct"],
		message: "Enter a share from 0 to 100",
	});
export type SetProjectShareInput = z.infer<typeof setProjectShareInput>;

export const clearProjectShareInput = z.object(shareFields);
export type ClearProjectShareInput = z.infer<typeof clearProjectShareInput>;

/** Lines and rows of one project for a month (default: this month). */
export const projectSharesMonthInput = z.object({
	projectId: z.uuid(),
	month: monthStartSchema.optional(),
});

/** The query of `GET .../budget/people`: a month as yyyy-MM. */
export const budgetPeopleQueryInput = z.object({
	month: z
		.string()
		.regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected yyyy-MM")
		.optional(),
});

export const budgetPeopleInput = budgetPeopleQueryInput.extend({
	projectId: z.uuid(),
});
