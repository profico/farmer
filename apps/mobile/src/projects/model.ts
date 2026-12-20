/**
 * The pure parts of the project screens: the list in groups by client, the
 * mark of a project, and the body of a create or a change. The rules are
 * the rules of the web app (`routes/$orgSlug/projects/*`).
 */

import type {
	NewProject,
	ProjectDetail,
	ProjectPatch,
} from "@farmer/api-client";

export type ProjectType = NonNullable<ProjectPatch["type"]>;
export type BudgetCadence = NonNullable<ProjectPatch["budgetCadence"]>;

export const BUDGET_CADENCES: { value: BudgetCadence; label: string }[] = [
	{ value: "total", label: "Total" },
	{ value: "monthly", label: "Each month" },
	{ value: "yearly", label: "Each year" },
];

const asCadence = (cadence: string | undefined): BudgetCadence =>
	BUDGET_CADENCES.find((item) => item.value === cadence)?.value ?? "total";

export const PROJECT_TYPES: {
	value: ProjectType;
	label: string;
	hint: string;
}[] = [
	{
		value: "product_team",
		label: "Product team",
		hint: "A standing team on a retainer.",
	},
	{
		value: "fixed_scope",
		label: "Fixed scope",
		hint: "A bounded piece of work with an hour budget.",
	},
	{ value: "hourly", label: "Hourly", hint: "Billed by the hour as it goes." },
	{
		value: "maintenance",
		label: "Maintenance",
		hint: "Ongoing upkeep.",
	},
	{ value: "internal", label: "Internal", hint: "Our own work. Never billed." },
];

const asProjectType = (type: string): ProjectType =>
	PROJECT_TYPES.find((item) => item.value === type)?.value ?? "product_team";

export const typeLabel = (type: string) =>
	PROJECT_TYPES.find((item) => item.value === type)?.label ?? type;

/** `[CODE] Name`, as every screen of the web writes a project. */
export const projectTitle = (project: { name: string; code: string | null }) =>
	project.code ? `[${project.code}] ${project.name}` : project.name;

const UPLOAD_PREFIX = "/api/files/";
const UPLOAD_KEY =
	/^orgs\/[A-Za-z0-9_-]{1,64}\/(?:project-icon|org-logo)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|gif|webp|svg)$/;

/** True for the path of an uploaded image, as `isUploadedFile` in the
 *  core decides. Any other text is an emoji. */
export const isUploadedIcon = (icon: string | null) =>
	icon !== null &&
	icon.startsWith(UPLOAD_PREFIX) &&
	UPLOAD_KEY.test(icon.slice(UPLOAD_PREFIX.length));

/** The text of a project's mark: its emoji, or the first letter of its
 *  name. For an upload it is the letter, which `ProjectMark` shows in
 *  place of an image that it cannot draw. */
export const markOf = (icon: string | null, name: string) =>
	icon && !isUploadedIcon(icon)
		? icon
		: name.trim().charAt(0).toUpperCase() || "?";

export type ProjectSort = "month" | "name";

export const PROJECT_SORTS: { value: ProjectSort; label: string }[] = [
	{ value: "month", label: "This month" },
	{ value: "name", label: "Name" },
];

/** True when the project holds the search text in its name, its code or
 *  the name of its client. */
export const projectMatches = (project: ProjectDetail, search: string) => {
	const needle = search.trim().toLowerCase();
	if (!needle) return true;
	return [project.name, project.code ?? "", project.client.name].some((text) =>
		text.toLowerCase().includes(needle),
	);
};

const compareProjects =
	(sort: ProjectSort) => (a: ProjectDetail, b: ProjectDetail) =>
		(sort === "month" ? b.stats.monthSeconds - a.stats.monthSeconds : 0) ||
		a.name.localeCompare(b.name, "hr");

export type ClientGroup = {
	id: string;
	name: string;
	monthSeconds: number;
	projects: ProjectDetail[];
};

/**
 * The active projects in groups by client. By hours, the client with the
 * most hours this month is first, and so is the project in it. By name,
 * the groups and the projects are in alphabetical order.
 */
export const groupByClient = (
	projects: ProjectDetail[],
	sort: ProjectSort,
): ClientGroup[] => {
	const groups = new Map<string, ClientGroup>();
	for (const project of projects) {
		const group = groups.get(project.client.id) ?? {
			id: project.client.id,
			name: project.client.name,
			monthSeconds: 0,
			projects: [],
		};
		group.projects.push(project);
		group.monthSeconds += project.stats.monthSeconds;
		groups.set(project.client.id, group);
	}
	return [...groups.values()]
		.sort(
			(a, b) =>
				(sort === "month" ? b.monthSeconds - a.monthSeconds : 0) ||
				a.name.localeCompare(b.name, "hr"),
		)
		.map((group) => ({
			...group,
			projects: [...group.projects].sort(compareProjects(sort)),
		}));
};

/** The archived projects, in the order of the sort. */
export const sortProjects = (projects: ProjectDetail[], sort: ProjectSort) =>
	[...projects].sort(compareProjects(sort));

/** The starting budget cadence of a type. The type is only a preset. Mirrors
 *  `PROJECT_TYPE_PRESETS` in the core (`lib/project-presets.ts`), which the
 *  server also applies to a field that a create leaves out. */
const PRESET_CADENCE = {
	product_team: "monthly",
	fixed_scope: "total",
	hourly: "total",
	maintenance: "monthly",
	internal: "total",
} satisfies Record<ProjectType, BudgetCadence>;

/** The starting "budget for each person" of a type. Mirrors the core too. */
const PRESET_BY_PERSON = {
	product_team: true,
	fixed_scope: false,
	hourly: false,
	maintenance: false,
	internal: false,
} satisfies Record<ProjectType, boolean>;

/** The form after a change of the type: the preset fills the cadence and the
 *  budget for each person, unless the person already chose one. A project
 *  that exists has `cadenceTouched`, so its type changes neither. */
export const withType = (
	form: ProjectForm,
	type: ProjectType,
): ProjectForm => ({
	...form,
	type,
	budgetCadence: form.cadenceTouched
		? form.budgetCadence
		: PRESET_CADENCE[type],
	budgetByPerson: form.cadenceTouched
		? form.budgetByPerson
		: PRESET_BY_PERSON[type],
});

/** The fields of the project form, as text. */
export type ProjectForm = {
	name: string;
	code: string;
	clientId: string;
	type: ProjectType;
	icon: string;
	budgetHours: string;
	budgetCadence: BudgetCadence;
	/** The person chose the cadence: a change of the type keeps it. */
	cadenceTouched?: boolean;
	/** The project has a budget for each person: the shares set the hours and
	 *  the cadence, so the form shows neither and sends neither. */
	budgetByPerson?: boolean;
	/** A day key, or "" for none. */
	startDate: string;
	deliveryDate: string;
	budgetAmount: string;
	hourlyPrice: string;
};

export const EMPTY_FORM: ProjectForm = {
	name: "",
	code: "",
	clientId: "",
	type: "product_team",
	icon: "",
	budgetHours: "",
	budgetCadence: PRESET_CADENCE.product_team,
	budgetByPerson: PRESET_BY_PERSON.product_team,
	startDate: "",
	deliveryDate: "",
	budgetAmount: "",
	hourlyPrice: "",
};

export const NAME_MAX_LENGTH = 120;
export const CODE_MAX_LENGTH = 16;

/** The form of a project that exists. */
export const formOf = (project: ProjectDetail): ProjectForm => ({
	name: project.name,
	code: project.code ?? "",
	clientId: project.client.id,
	type: asProjectType(project.type),
	icon: project.icon ?? "",
	budgetHours:
		project.budgetSeconds !== null ? String(project.budgetSeconds / 3600) : "",
	budgetCadence: asCadence(project.budgetCadence),
	cadenceTouched: true,
	budgetByPerson: project.budgetByPerson === true,
	startDate: project.startDate ?? "",
	deliveryDate: project.deliveryDate ?? "",
	budgetAmount: project.budgetAmount ?? "",
	hourlyPrice: project.hourlyPrice ?? "",
});

const AMOUNT = /^\d+(\.\d{1,2})?$/;
const HOURS = /^\d+(\.\d+)?$/;

export type FormErrors = { [field in keyof ProjectForm]?: string };

/** The errors of the form, in the words of the web form. */
export const validateForm = (form: ProjectForm): FormErrors => {
	const errors: FormErrors = {};
	if (!form.name.trim()) errors.name = "Required";
	if (!form.clientId) errors.clientId = "Required";
	const hours = form.budgetHours.trim();
	if (hours && !form.budgetByPerson) {
		const value = Number(hours);
		if (!HOURS.test(hours)) errors.budgetHours = "Must be an amount";
		else if (!(value > 0 && value <= 100_000)) {
			errors.budgetHours = "Must be 1 to 100,000";
		}
	}
	if (
		form.budgetCadence === "total" &&
		form.startDate &&
		form.deliveryDate &&
		form.deliveryDate < form.startDate
	) {
		errors.deliveryDate = "The delivery date cannot be before the start date";
	}
	const amount = form.budgetAmount.trim();
	if (amount && !AMOUNT.test(amount)) errors.budgetAmount = "Must be an amount";
	const price = form.hourlyPrice.trim();
	if (price && !AMOUNT.test(price)) errors.hourlyPrice = "Must be an amount";
	return errors;
};

export const newProjectOf = (form: ProjectForm): NewProject => {
	// The shares set the hours, the cadence and the delivery date.
	const own = form.budgetByPerson !== true;
	return {
		name: form.name.trim(),
		code: form.code.trim() || undefined,
		clientId: form.clientId,
		type: form.type,
		icon: form.icon.trim() || null,
		budgetHours:
			own && form.budgetHours.trim()
				? Number(form.budgetHours.trim())
				: undefined,
		budgetCadence: own ? form.budgetCadence : undefined,
		budgetByPerson: !own,
		startDate: form.startDate || undefined,
		deliveryDate: own ? form.deliveryDate || undefined : undefined,
		budgetAmount: form.budgetAmount.trim() || undefined,
		hourlyPrice: form.hourlyPrice.trim() || undefined,
	};
};

/** Only what changed. */
export const patchOf = (
	before: ProjectForm,
	after: ProjectForm,
): ProjectPatch => {
	const patch: ProjectPatch = {};
	if (after.name.trim() !== before.name) patch.name = after.name.trim();
	if (after.code.trim() !== before.code) patch.code = after.code.trim();
	if (after.clientId !== before.clientId) patch.clientId = after.clientId;
	if (after.icon.trim() !== before.icon) patch.icon = after.icon.trim() || null;
	// The hours budget, its cadence and the dates do not depend on the type.
	const byPerson = after.budgetByPerson === true;
	if (!byPerson && after.budgetHours.trim() !== before.budgetHours) {
		patch.budgetHours = after.budgetHours.trim()
			? Number(after.budgetHours.trim())
			: null;
	}
	if (!byPerson && after.budgetCadence !== before.budgetCadence) {
		patch.budgetCadence = after.budgetCadence;
	}
	if (after.startDate !== before.startDate) {
		patch.startDate = after.startDate || null;
	}
	if (after.deliveryDate !== before.deliveryDate) {
		patch.deliveryDate = after.deliveryDate || null;
	}
	if (after.type !== before.type) patch.type = after.type;
	if (after.budgetAmount.trim() !== before.budgetAmount) {
		patch.budgetAmount = after.budgetAmount.trim() || null;
	}
	if (after.hourlyPrice.trim() !== before.hourlyPrice) {
		patch.hourlyPrice = after.hourlyPrice.trim() || null;
	}
	return patch;
};

export const isEmptyPatch = (patch: ProjectPatch) =>
	Object.keys(patch).length === 0;

/** Above this many repositories to link, the list waits for a search, as
 *  on the web: nobody scrolls hundreds of names for the one they know. */
export const SEARCH_FIRST_THRESHOLD = 10;

/** How old the repository list is: "just now", "12 min ago", "3 h ago",
 *  "2 d ago", as the web writes it. */
export const formatAge = (fetchedAt: string, now: number) => {
	const minutes = Math.floor((now - Date.parse(fetchedAt)) / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	return `${Math.floor(hours / 24)} d ago`;
};
