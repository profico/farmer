import { z } from "zod";

import { dayKeySchema } from "./day-key";
import { uploadedFilePath } from "./uploads";

export const budgetCadenceEnum = z.enum(["total", "monthly", "yearly"]);
export type BudgetCadenceValue = z.infer<typeof budgetCadenceEnum>;

export const projectTypeEnum = z.enum([
	"product_team",
	"fixed_scope",
	"hourly",
	"maintenance",
	"internal",
]);
export type ProjectTypeValue = z.infer<typeof projectTypeEnum>;

export const projectRoleEnum = z.enum(["member", "team_lead", "pm"]);
export type ProjectRoleValue = z.infer<typeof projectRoleEnum>;

// Money is display-only and never computed against, so it stays a decimal string
// matching the `numeric` column rather than becoming a number. Empty ⇒ null.
const money = z
	.string()
	.trim()
	.regex(/^\d+(\.\d{1,2})?$/, "Expected an amount like 1500 or 1500.00")
	.optional()
	.nullable();

const baseProject = {
	name: z.string().trim().min(1, "Name is required").max(120),
	clientId: z.uuid(),
	code: z.string().trim().max(16).optional(),
	type: projectTypeEnum,
	// An emoji, or the path of an uploaded image. The emoji is loose on purpose
	// — a flag or a family is several code points, and a skin-toned ZWJ
	// sequence runs past 16 UTF-16 units (the picker's longest today is 15, a
	// family with four tones is 19) — and short enough that nothing but an
	// emoji fits. An upload path is far longer, so it only ever matches the
	// second branch. Null clears it.
	icon: z
		.string()
		.trim()
		.min(1)
		.max(32)
		.or(uploadedFilePath)
		.optional()
		.nullable(),
	// Any project type: the hours budget is the only budget that usage and the
	// alerts are computed on.
	budgetHours: z.coerce.number().positive().max(100_000).optional().nullable(),
	budgetCadence: budgetCadenceEnum.optional(),
	// Lines for each person. Omitted on create: the type is the preset.
	budgetByPerson: z.boolean().optional(),
	// yyyy-MM-dd. Null clears it.
	startDate: dayKeySchema.optional().nullable(),
	deliveryDate: dayKeySchema.optional().nullable(),
	// Display-only context beside the hour figures.
	budgetAmount: money,
	// Display-only, visible to that project's PMs and Admins.
	hourlyPrice: money,
};

// The type is only a preset (lib/project-presets.ts): every field is valid on
// every type, so only the dates are cross-checked. Only a total budget uses
// the delivery date, so the check runs only for an explicit "total". The
// service checks the effective cadence.
const typeConfigRefinement = <
	T extends {
		startDate?: string | null;
		deliveryDate?: string | null;
		budgetCadence?: string;
		budgetByPerson?: boolean;
	},
>(
	data: T,
	ctx: z.RefinementCtx,
) => {
	// A budget for each person is monthly and has no delivery date.
	if (
		data.budgetByPerson !== true &&
		data.budgetCadence === "total" &&
		data.startDate != null &&
		data.deliveryDate != null &&
		data.deliveryDate < data.startDate
	) {
		ctx.addIssue({
			code: "custom",
			path: ["deliveryDate"],
			message: "The delivery date cannot be before the start date",
		});
	}
};

export const createProjectInput = z
	.object(baseProject)
	.superRefine(typeConfigRefinement);
export type CreateProjectInput = z.infer<typeof createProjectInput>;

// A partial patch, matching updateTaskInput: an edit form that only owns the
// name and the icon must not have to round-trip the client and budgets just
// to avoid nulling them. Every key is optional and an omitted one is left
// untouched by the service.
export const updateProjectInput = z
	.object({
		projectId: z.uuid(),
		name: baseProject.name.optional(),
		clientId: baseProject.clientId.optional(),
		code: baseProject.code,
		type: baseProject.type.optional(),
		icon: baseProject.icon,
		// Anyone in the organization may log time on it, assigned or not.
		openToOrg: z.boolean().optional(),
		budgetHours: baseProject.budgetHours,
		budgetCadence: baseProject.budgetCadence,
		budgetByPerson: baseProject.budgetByPerson,
		startDate: baseProject.startDate,
		deliveryDate: baseProject.deliveryDate,
		budgetAmount: baseProject.budgetAmount,
		hourlyPrice: baseProject.hourlyPrice,
	})
	.superRefine(typeConfigRefinement);
export type UpdateProjectInput = z.infer<typeof updateProjectInput>;

export const projectIdInput = z.uuid();
export type ProjectIdInput = z.infer<typeof projectIdInput>;

export const listProjectMembersInput = z.uuid();
export type ListProjectMembersInput = z.infer<typeof listProjectMembersInput>;

export const assignProjectMemberInput = z.object({
	projectId: z.uuid(),
	userId: z.string().min(1),
	role: projectRoleEnum.default("member"),
});
export type AssignProjectMemberInput = z.infer<typeof assignProjectMemberInput>;

export const removeProjectMemberInput = z.object({
	projectId: z.uuid(),
	userId: z.string().min(1),
});
export type RemoveProjectMemberInput = z.infer<typeof removeProjectMemberInput>;

// A change of role on the REST API names the role it sets. Without
// `required`, the default above would turn a body with no role into a
// demotion to member.
export const changeProjectMemberRoleInput = assignProjectMemberInput.required({
	role: true,
});
export type ChangeProjectMemberRoleInput = z.infer<
	typeof changeProjectMemberRoleInput
>;
