import type { Client } from "@farmer/api-client";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";

import { FormCluster, FormPart } from "../../forms/form-cluster";
import { dayKeyInTimeZone } from "../../lib/days";
import { MenuPicker } from "../../reports/components/menu-picker";
import { DateField } from "../../time/components/date-field";
import { SwitchRow } from "../../time/components/switch-row";
import { ActionButton, Field, Text } from "../../ui/components";
import { usePalette } from "../../ui/theme";
import { SPACE } from "../../ui/type";
import {
	BUDGET_CADENCES,
	type BudgetCadence,
	CODE_MAX_LENGTH,
	type FormErrors,
	NAME_MAX_LENGTH,
	PROJECT_TYPES,
	type ProjectForm,
	type ProjectType,
	withType,
} from "../model";
import { ProjectMark } from "./project-mark";

const CODE_HINT = "The name and code appear as [CODE] Name everywhere.";
const HOURS_HINT =
	"Total counts all time. The other two start again each period.";

/** iOS lists the controls as rows of one group, and shows the note of a
 *  row in the footer of the group. Android stacks the note under it. */
const noted = (row: ReactNode, note: ReactNode) =>
	Platform.OS === "ios" ? (
		row
	) : (
		<View style={{ gap: SPACE.xs }}>
			{row}
			{note}
		</View>
	);

/** The value of the client menu when no client is chosen yet. */
const NO_CLIENT = "";

const dayNow = () =>
	dayKeyInTimeZone(
		new Date(),
		Intl.DateTimeFormat().resolvedOptions().timeZone,
	);

/** A date that may be empty: a switch, and the date under it when it is on. */
function OptionalDate({
	title,
	value,
	onChange,
	minimum,
}: {
	title: string;
	value: string;
	onChange: (day: string) => void;
	minimum?: string;
}) {
	return (
		<>
			<SwitchRow
				title={title}
				value={value !== ""}
				onValueChange={(on) => onChange(on ? (minimum ?? dayNow()) : "")}
			/>
			{value ? (
				<DateField
					label={title}
					value={value}
					minimum={minimum}
					onChange={onChange}
				/>
			) : null}
		</>
	);
}

/** The hours budget of any project type: the hours, the window they count
 *  in, and the two dates. */
function BudgetFields({
	form,
	set,
	errors,
}: {
	form: ProjectForm;
	set: (patch: Partial<ProjectForm>) => void;
	errors: FormErrors;
}) {
	const palette = usePalette();
	return (
		<FormCluster>
			<FormPart
				footerError={Boolean(errors.budgetHours ?? errors.deliveryDate)}
				groupFooter={
					errors.budgetHours ??
					errors.deliveryDate ??
					(form.budgetByPerson ? undefined : HOURS_HINT)
				}
			>
				{form.budgetByPerson ? (
					<Text variant="bodyMedium" color={palette.onSurfaceVariant}>
						Monthly, the sum of the shares
					</Text>
				) : (
					<>
						<Field
							label="Budget, hours"
							value={form.budgetHours}
							onChangeText={(budgetHours) => set({ budgetHours })}
							placeholder="e.g. 400"
							keyboardType="decimal-pad"
							error={errors.budgetHours}
						/>
						{noted(
							<MenuPicker<BudgetCadence>
								label="Budget covers"
								row
								fill
								options={BUDGET_CADENCES}
								value={form.budgetCadence}
								onChange={(budgetCadence) =>
									set({ budgetCadence, cadenceTouched: true })
								}
							/>,
							<Text variant="bodySmall" color={palette.onSurfaceVariant}>
								{HOURS_HINT}
							</Text>,
						)}
					</>
				)}
				<OptionalDate
					title="Start date"
					value={form.startDate}
					onChange={(startDate) => set({ startDate })}
				/>
				{/* Only a total budget uses it. A stored value stays. */}
				{form.budgetCadence === "total" && !form.budgetByPerson ? (
					<OptionalDate
						title="Delivery date"
						value={form.deliveryDate}
						minimum={form.startDate || undefined}
						onChange={(deliveryDate) => set({ deliveryDate })}
					/>
				) : null}
				{errors.deliveryDate && Platform.OS !== "ios" ? (
					<Text variant="bodySmall" color={palette.error}>
						{errors.deliveryDate}
					</Text>
				) : null}
			</FormPart>
		</FormCluster>
	);
}

/**
 * The fields of a project: the create form and the settings. The money
 * fields show on every type, and only when `showMoney` is true: the server
 * sends no money to a person who may not see it.
 */
export function ProjectFields({
	form,
	onChange,
	errors,
	clients,
	showMoney,
	iconIsUpload = false,
	upload,
}: {
	form: ProjectForm;
	onChange: (form: ProjectForm) => void;
	errors: FormErrors;
	clients: Client[];
	showMoney: boolean;
	/** The icon is the path of an uploaded image. */
	iconIsUpload?: boolean;
	/** The Server stores images (`uploads`): the icon can be an uploaded
	 *  image. `onPress` lets the person choose one, and puts its path in
	 *  the form; Save stores it, as on the web. */
	upload?: { busy: boolean; onPress: () => void };
}) {
	const palette = usePalette();
	const set = (patch: Partial<ProjectForm>) => onChange({ ...form, ...patch });
	const type = PROJECT_TYPES.find((item) => item.value === form.type);
	const clientOptions = [
		...(form.clientId ? [] : [{ value: NO_CLIENT, label: "Pick a client" }]),
		...clients.map((client) => ({ value: client.id, label: client.name })),
	];

	return (
		<View style={{ gap: SPACE.l }}>
			<FormCluster>
				<FormPart
					footerError={Boolean(errors.name)}
					groupFooter={errors.name ?? CODE_HINT}
				>
					<Field
						label="Name"
						value={form.name}
						onChangeText={(name) => set({ name })}
						maxLength={NAME_MAX_LENGTH}
						error={errors.name}
						autoCapitalize="words"
					/>
					<Field
						label="Code"
						value={form.code}
						onChangeText={(code) => set({ code })}
						placeholder="ACME"
						maxLength={CODE_MAX_LENGTH}
						autoCapitalize="characters"
						autoCorrect={false}
						hint={CODE_HINT}
					/>
				</FormPart>
			</FormCluster>
			<FormCluster>
				<FormPart
					footerError={Boolean(errors.clientId)}
					groupFooter={errors.clientId ?? type?.hint}
				>
					{noted(
						<MenuPicker
							label="Client"
							row
							fill
							options={clientOptions}
							value={form.clientId}
							onChange={(clientId) => set({ clientId })}
						/>,
						errors.clientId ? (
							<Text variant="bodySmall" color={palette.error}>
								{errors.clientId}
							</Text>
						) : null,
					)}
					{noted(
						<MenuPicker<ProjectType>
							label="Type"
							row
							fill
							options={PROJECT_TYPES}
							value={form.type}
							onChange={(next) => onChange(withType(form, next))}
						/>,
						<Text variant="bodySmall" color={palette.onSurfaceVariant}>
							{type?.hint ?? ""}
						</Text>,
					)}
				</FormPart>
			</FormCluster>
			{/* iOS: the preview sits at the end of the row. Android: beside it. */}
			<View
				style={{ flexDirection: "row", gap: SPACE.m, alignItems: "flex-start" }}
			>
				{Platform.OS === "ios" ? null : (
					<View style={{ paddingTop: SPACE.l + SPACE.xs }}>
						<ProjectMark
							icon={form.icon.trim() || null}
							name={form.name}
							size="large"
						/>
					</View>
				)}
				<View style={{ flex: 1 }}>
					<Field
						label="Icon"
						value={iconIsUpload ? "" : form.icon}
						onChangeText={(icon) => set({ icon })}
						placeholder="An emoji"
						maxLength={16}
						autoCorrect={false}
						trailing={
							Platform.OS === "ios" ? (
								<ProjectMark
									icon={form.icon.trim() || null}
									name={form.name}
									size="small"
								/>
							) : undefined
						}
						hint={
							iconIsUpload
								? "An uploaded image. Type an emoji to use it in place of the image."
								: upload
									? "Optional. An emoji or an image."
									: "Optional"
						}
					/>
				</View>
			</View>
			{upload || iconIsUpload ? (
				<View
					style={{
						flexDirection: "row",
						justifyContent: "flex-end",
						gap: SPACE.s,
					}}
				>
					{iconIsUpload ? (
						<ActionButton
							label="Remove image"
							variant="text"
							disabled={upload?.busy}
							onPress={() => set({ icon: "" })}
						/>
					) : null}
					{upload ? (
						<ActionButton
							label={upload.busy ? "Uploading" : "Upload image"}
							variant="outlined"
							disabled={upload.busy}
							onPress={upload.onPress}
						/>
					) : null}
				</View>
			) : null}
			<BudgetFields form={form} set={set} errors={errors} />
			{showMoney ? (
				<FormCluster>
					<FormPart
						footerError={Boolean(errors.budgetAmount)}
						groupFooter={errors.budgetAmount}
					>
						<Field
							label="Budget, amount"
							value={form.budgetAmount}
							onChangeText={(budgetAmount) => set({ budgetAmount })}
							placeholder="e.g. 32000"
							keyboardType="decimal-pad"
							error={errors.budgetAmount}
						/>
					</FormPart>
				</FormCluster>
			) : null}
			{showMoney ? (
				<Field
					label="Default hourly price"
					value={form.hourlyPrice}
					onChangeText={(hourlyPrice) => set({ hourlyPrice })}
					placeholder="e.g. 85"
					keyboardType="decimal-pad"
					error={errors.hourlyPrice}
					hint="PMs and admins only"
				/>
			) : null}
		</View>
	);
}
