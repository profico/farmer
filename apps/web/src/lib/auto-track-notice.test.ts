import { expect, test } from "bun:test";

import { autoTrackNotice } from "./auto-track-notice.ts";

const all = {
	githubConnected: true,
	githubOn: true,
	googleConnected: true,
	googleOn: true,
};

test("everything on says nothing", () => {
	expect(autoTrackNotice(all)).toBeNull();
});

test("nothing connected is one notice, not a list", () => {
	expect(
		autoTrackNotice({ ...all, githubConnected: false, googleConnected: false })
			?.title,
	).toBe("Connect your integrations");
});

test("a partial setup names only what is missing", () => {
	expect(
		autoTrackNotice({ ...all, googleConnected: false, githubOn: false })?.body,
	).toBe("Connect Google Calendar and turn on commit sync.");
});
