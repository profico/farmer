import { eq } from "drizzle-orm";

import { db } from "../db";
import { projectBudgetAlert } from "../db/schema/notifications";

/** Start the 80 and 100 percent thresholds of a project over. Call it when
 *  the budget changes, so a threshold can fire again. */
export const resetBudgetAlerts = async (
	executor: Pick<typeof db, "delete">,
	projectId: string,
): Promise<void> => {
	await executor
		.delete(projectBudgetAlert)
		.where(eq(projectBudgetAlert.projectId, projectId));
};
