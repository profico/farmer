import { formatDayKey } from "@farmer/core/lib/time";
import type { PersonCard } from "@farmer/core/services";
import { SlackLogoIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type * as React from "react";

import { PersonAvatar } from "#/components/person-avatar.tsx";
import { ProjectIcon } from "#/components/projects/project-icon.tsx";
import {
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
} from "#/components/ui/hover-card.tsx";
import { Skeleton } from "#/components/ui/skeleton.tsx";
import { useOrgSlug } from "#/hooks/use-org-slug.ts";
import { cn } from "#/lib/utils.ts";
import { personCardQuery } from "#/queries/members.ts";

export type CardFact = { label: string; value: React.ReactNode };

/**
 * The trigger is the reference itself (`render`, usually a `<Link>`), so the
 * card adds no element to a table cell. `facts` are figures the page already
 * holds; the person card adds what the row cannot know.
 */
type CardProps = {
	render: React.ReactElement;
	children: React.ReactNode;
	facts?: CardFact[];
};

export function PersonHoverCard({
	userId,
	name,
	render,
	children,
	facts = [],
}: CardProps & { userId: string; name: string }) {
	return (
		<HoverCard>
			<HoverCardTrigger render={render}>{children}</HoverCardTrigger>
			<HoverCardContent className="p-0">
				<PersonCardBody userId={userId} name={name} facts={facts} />
			</HoverCardContent>
		</HoverCard>
	);
}

// Mounted only while the card is open, so the query runs on hover.
function PersonCardBody({
	userId,
	name,
	facts,
}: {
	userId: string;
	name: string;
	facts: CardFact[];
}) {
	const { data } = useQuery(personCardQuery(useOrgSlug(), userId));
	const upcoming = data?.away.filter((r) => r.from > data.today) ?? [];
	return (
		<>
			<CardHead>
				<PersonAvatar userId={userId} name={name} size="lg" />
				<CardTitle
					title={name}
					subtitle={
						data ? (
							<Availability card={data} />
						) : (
							<Skeleton className="h-4 w-32" />
						)
					}
				/>
			</CardHead>
			{upcoming.length > 0 && (
				<CardSection label="Time off">
					{upcoming.map((r) => (
						<div key={r.from} className="flex justify-between gap-4">
							<span>{rangeLabel(r.from, r.to)}</span>
							{r.type && (
								<span className="text-muted-foreground">{r.type}</span>
							)}
						</div>
					))}
				</CardSection>
			)}
			{data && data.sharedProjects.length > 0 && (
				<CardSection label="You both work on">
					{data.sharedProjects.map((p) => (
						<div key={p.id} className="flex items-center gap-2">
							<ProjectIcon icon={p.icon} name={p.name} size="xs" />
							<span className="truncate">{p.name}</span>
						</div>
					))}
				</CardSection>
			)}
			<Facts facts={facts} />
			{data?.slackUrl && (
				<a
					href={data.slackUrl}
					className="flex items-center gap-2 border-t border-line2 px-4 py-2.5 text-sm text-muted-foreground transition-colors duration-(--dur-fast) hover:bg-muted hover:text-foreground"
				>
					<SlackLogoIcon className="size-4" />
					Message on Slack
				</a>
			)}
		</>
	);
}

function Availability({ card }: { card: PersonCard }) {
	const now = card.away.find((r) => r.from <= card.today);
	if (now) {
		return (
			<Status tone="away">
				Off until {formatDayKey(now.to, { year: false })}
				{now.type && ` · ${now.type}`}
			</Status>
		);
	}
	if (card.hoursToday) {
		return (
			<Status tone="in">
				Works {card.hoursToday.start} to {card.hoursToday.end} today
			</Status>
		);
	}
	return <Status tone="off">Not working today</Status>;
}

function Status({
	tone,
	children,
}: {
	tone: "away" | "in" | "off";
	children: React.ReactNode;
}) {
	return (
		<span className="flex items-center gap-1.5">
			<span
				aria-hidden
				className={cn(
					"size-1.5 shrink-0 rounded-full",
					tone === "away" && "bg-warn",
					tone === "in" && "bg-ok",
					tone === "off" && "bg-faint",
				)}
			/>
			<span className="truncate">{children}</span>
		</span>
	);
}

const rangeLabel = (from: string, to: string) =>
	from === to
		? formatDayKey(from, { year: false })
		: `${formatDayKey(from, { year: false })} to ${formatDayKey(to, { year: false })}`;

export function ProjectHoverCard({
	project,
	render,
	children,
	facts = [],
}: CardProps & {
	project: {
		name: string;
		icon: string | null;
		code: string | null;
		clientName: string | null;
	};
}) {
	return (
		<HoverCard>
			<HoverCardTrigger render={render}>{children}</HoverCardTrigger>
			<HoverCardContent className="p-0">
				<CardHead>
					<ProjectIcon icon={project.icon} name={project.name} />
					<CardTitle
						title={project.name}
						subtitle={
							[project.code, project.clientName].filter(Boolean).join(" · ") ||
							undefined
						}
					/>
				</CardHead>
				<Facts facts={facts} />
			</HoverCardContent>
		</HoverCard>
	);
}

const CardHead = ({ children }: { children: React.ReactNode }) => (
	<div className="flex items-center gap-3 p-4">{children}</div>
);

function CardSection({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div className="space-y-1.5 border-t border-line2 px-4 py-3 text-sm">
			<div className="eyebrow text-muted-foreground">{label}</div>
			{children}
		</div>
	);
}

function Facts({ facts }: { facts: CardFact[] }) {
	if (facts.length === 0) return null;
	return (
		<dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 border-t border-line2 px-4 py-3 text-sm">
			{facts.map((fact) => (
				<div key={fact.label} className="contents">
					<dt className="text-muted-foreground">{fact.label}</dt>
					<dd className="mono text-right">{fact.value}</dd>
				</div>
			))}
		</dl>
	);
}

function CardTitle({
	title,
	subtitle,
}: {
	title: string;
	subtitle?: React.ReactNode;
}) {
	return (
		<div className="min-w-0 flex-1">
			<div className="truncate font-medium">{title}</div>
			{subtitle && (
				<div className="text-sm text-muted-foreground">{subtitle}</div>
			)}
		</div>
	);
}
