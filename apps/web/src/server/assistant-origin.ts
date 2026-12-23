/**
 * Whether the cookie-authenticated stream route may take this request: a JSON
 * body from this site's own page. A JSON content type needs a preflight from
 * another origin, and the route answers none.
 */
export const isFromOwnPage = (request: Request) => {
	const type = request.headers.get("content-type") ?? "";
	const site = request.headers.get("sec-fetch-site");
	return (
		type.toLowerCase().startsWith("application/json") &&
		(site === null || site === "same-origin")
	);
};
