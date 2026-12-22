import { queryOptions } from "@tanstack/react-query";

import { getMyTodo } from "#/server/todo.ts";

import { queryKeys } from "./keys.ts";

// Under "budget" in the time-entries family: an entry, a share or a budget
// that changes can add or remove an item.
export const myTodoQuery = (org: string, today: string) =>
	queryOptions({
		queryKey: [...queryKeys(org).timeEntries, "budget", "todo", today],
		queryFn: () => getMyTodo(),
	});
