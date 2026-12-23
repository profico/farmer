import { expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assertNotLink } from "./init";

test("init writes a plain file or a new one, never through a link", async () => {
	const dir = await mkdtemp(join(tmpdir(), "farmer-init-"));
	try {
		const link = join(dir, ".farmer.jsonc");
		await assertNotLink(link, ".farmer.jsonc");
		await Bun.write(join(dir, "plain"), "{}");
		await assertNotLink(join(dir, "plain"), "plain");
		await symlink(join(dir, "missing"), link);
		await expect(assertNotLink(link, ".farmer.jsonc")).rejects.toThrow(
			"is a link",
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
