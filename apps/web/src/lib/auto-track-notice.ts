// "a", "a and b", "a, b and c"
const joinAnd = (parts: string[]): string =>
	parts.length <= 1
		? (parts[0] ?? "")
		: `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

type Service = {
	name: string;
	connected: boolean;
	/** The auto-sync toggle of the service. */
	on: boolean;
	sync: string;
};

/** What the person can still connect or turn on, or null when all of it is. */
export const autoTrackNotice = (services: {
	githubConnected: boolean;
	githubOn: boolean;
	googleConnected: boolean;
	googleOn: boolean;
}): { title: string; body: string } | null => {
	const list: Service[] = [
		{
			name: "GitHub",
			connected: services.githubConnected,
			on: services.githubOn,
			sync: "commit sync",
		},
		{
			name: "Google Calendar",
			connected: services.googleConnected,
			on: services.googleOn,
			sync: "meeting sync",
		},
	];
	const missing = list.filter((s) => !s.connected);
	if (missing.length === list.length) {
		return {
			title: "Connect your integrations",
			body: "Log commits and meetings automatically.",
		};
	}
	const off = list.filter((s) => s.connected && !s.on);
	const clauses = [];
	if (missing.length > 0) {
		clauses.push(`connect ${joinAnd(missing.map((s) => s.name))}`);
	}
	if (off.length > 0) {
		clauses.push(`turn on ${joinAnd(off.map((s) => s.sync))}`);
	}
	if (clauses.length === 0) return null;
	const sentence = joinAnd(clauses);
	return {
		title: "Automate time tracking",
		body: `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`,
	};
};
