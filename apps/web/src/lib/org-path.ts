// The top-level paths that are not a workspace. Each one is an entry in
// `routes/`, and `org-path.test.ts` keeps the two lists in step.
const NOT_A_WORKSPACE = new Set([
	".well-known",
	"_serverFn",
	"accept-invite",
	"api",
	"api-docs",
	"choose-organization",
	"cli",
	"device",
	"login",
	"mcp-consent",
	"no-access",
]);

/** The header that names the page's workspace on a `fetch` to a server route
 *  that the session cookie authenticates (`resolveApiOrgContext`). */
export const ORG_SLUG_HEADER = "x-farmer-org";

/** The workspace slug of a page path, or null for a page outside `/$orgSlug`. */
export const orgSlugFromPath = (pathname: string): string | null => {
	const first = pathname.split("/")[1] ?? "";
	if (first === "" || NOT_A_WORKSPACE.has(first)) return null;
	try {
		return decodeURIComponent(first);
	} catch {
		// A malformed escape names no workspace.
		return null;
	}
};

export const notAWorkspaceForTests = NOT_A_WORKSPACE;
