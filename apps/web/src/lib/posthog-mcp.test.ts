import { describe, expect, test } from "bun:test";

import { redactContent } from "./posthog-mcp";

const TEXT = "Error: This timer belongs to Client One.";

describe("redactContent", () => {
	test("an empty list that gives a reason counts as empty", async () => {
		const call = await redactContent({
			event: "$mcp_tool_call",
			distinct_id: "user-1",
			properties: {
				$mcp_response: {
					content: [
						{
							type: "text",
							text: JSON.stringify({ days: [], emptyReason: "Not connected" }),
						},
					],
				},
			},
			type: "capture",
			timestamp: new Date().toISOString(),
		});
		expect(call?.properties.mcp_result_rows).toBe(0);
		expect(call?.properties.mcp_result_empty).toBe(true);
	});

	test("removes the text of a failed call while content capture is off", async () => {
		const saved = process.env.POSTHOG_AI_CAPTURE_CONTENT;
		delete process.env.POSTHOG_AI_CAPTURE_CONTENT;
		try {
			const call = await redactContent({
				event: "$mcp_tool_call",
				distinct_id: "user-1",
				properties: {
					$mcp_error_message: TEXT,
					$mcp_error_type: "Error",
				},
				type: "capture",
				timestamp: new Date().toISOString(),
			});
			const exception = await redactContent({
				event: "$exception",
				distinct_id: "user-1",
				properties: {
					$exception_list: [{ type: "Error", value: TEXT }],
				},
				type: "capture",
				timestamp: new Date().toISOString(),
			});
			expect(JSON.stringify([call, exception])).not.toContain("Client One");
			expect(exception?.properties.$exception_list).toEqual([
				{ type: "Error", value: "[redacted]" },
			]);
			expect(call?.properties.$mcp_error_type).toBe("Error");
		} finally {
			if (saved !== undefined) process.env.POSTHOG_AI_CAPTURE_CONTENT = saved;
		}
	});
});
