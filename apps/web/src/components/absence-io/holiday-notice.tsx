import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { MenuPath } from "#/components/menu-path.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { holidayAlignmentQuery } from "#/queries/holidays.ts";

type Holiday = { date: string; name: string };

const formatDay = (date: string) =>
	new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
		month: "long",
		day: "numeric",
		timeZone: "UTC",
	});

function MismatchList({ title, items }: { title: string; items: Holiday[] }) {
	if (items.length === 0) return null;
	return (
		<div>
			<p className="font-medium">{title}</p>
			<ul className="text-muted-foreground">
				{items.map((item) => (
					<li key={`${item.date}|${item.name}`}>
						{formatDay(item.date)}: {item.name}
					</li>
				))}
			</ul>
		</div>
	);
}

/** Where the holidays come from, when the workspace is connected to
 *  absence.io, and the days the two calendars do not share. */
export function HolidaySourceNotice({
	year,
	isAdmin,
}: {
	year: number;
	isAdmin: boolean;
}) {
	const orgSlug = useOrgSlug();
	const { data } = useQuery(holidayAlignmentQuery(orgSlug, year));
	if (!data?.connected) return null;

	const settings = isAdmin ? (
		<Link
			to="/$orgSlug/settings/workspace-integrations"
			params={{ orgSlug }}
			className="underlined"
		>
			<MenuPath steps={["Workspace", "Integrations"]} />
		</Link>
	) : null;
	const mismatch =
		data.onlyInFarmer.length > 0 || data.onlyInAbsenceIo.length > 0;

	return (
		<div className="mb-5 grid gap-3 text-sm" data-testid="holiday-source">
			<p>
				{data.preferred
					? `Holidays come from absence.io${data.fetched ? ", so they cannot be switched off here" : ""}.`
					: "absence.io is connected, but Farmer uses its own holidays."}
				{settings && <> Change this in {settings}.</>}
			</p>
			{mismatch && (
				<div className="grid gap-3 rounded-lg border border-line2 p-3">
					<p>
						The two calendars differ in {year}. A holiday in only one of them
						counts as a working day in the other.
					</p>
					<MismatchList
						title="Holiday only in Farmer"
						items={data.onlyInFarmer}
					/>
					<MismatchList
						title="Holiday only in absence.io"
						items={data.onlyInAbsenceIo}
					/>
				</div>
			)}
		</div>
	);
}
