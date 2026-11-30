import type {
	getAbsenceIoStatus,
	previewAbsenceIo,
} from "#/server/absence-io.ts";

export type AbsenceIoStatus = NonNullable<
	Awaited<ReturnType<typeof getAbsenceIoStatus>>
>;
export type AbsenceIoReason = AbsenceIoStatus["reasons"][number];
export type AbsenceIoPreview = Awaited<ReturnType<typeof previewAbsenceIo>>;

export type PersonName = (userId: string) => string;
