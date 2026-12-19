import type { BudgetCadenceValue, ProjectTypeValue } from "../schema/projects";

export interface ProjectPreset {
	budgetCadence: BudgetCadenceValue;
	budgetByPerson: boolean;
}

// The type is only a preset: it fills the starting values of the project's
// settings. Nothing else may branch on `project.type`.
export const PROJECT_TYPE_PRESETS = {
	product_team: { budgetCadence: "monthly", budgetByPerson: true },
	fixed_scope: { budgetCadence: "total", budgetByPerson: false },
	hourly: { budgetCadence: "total", budgetByPerson: false },
	maintenance: { budgetCadence: "monthly", budgetByPerson: false },
	internal: { budgetCadence: "total", budgetByPerson: false },
} satisfies Record<ProjectTypeValue, ProjectPreset>;
