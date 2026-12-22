import { createServerFn } from "@tanstack/react-start";

import { orgMiddleware } from "./auth";

// What the caller must do next, for the home page. Scoped by the service.
export const getMyTodo = createServerFn({ method: "GET" })
	.middleware([orgMiddleware])
	.handler(async ({ context }) => {
		const { todoService } = await import("@farmer/core/services");
		return todoService.mine(context.ctx);
	});
