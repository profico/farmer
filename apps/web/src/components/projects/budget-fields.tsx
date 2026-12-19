import { budgetCadenceEnum } from "@farmer/core/schema";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";

import { DatePicker } from "#/components/ui/date-picker.tsx";
import {
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "#/components/ui/form.tsx";
import { InputGroup, InputGroupInput } from "#/components/ui/input-group.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/components/ui/select.tsx";
import { Switch } from "#/components/ui/switch.tsx";

/** The form fields of the hours budget, shared by the create dialog and the
 *  settings page. Valid on every project type. */
export const budgetFieldsSchema = {
	budgetHours: z.union([
		z.literal(""),
		z
			.string()
			.trim()
			.regex(/^\d+(\.\d+)?$/, "Must be an amount")
			.refine((v) => {
				const n = Number(v);
				return n > 0 && n <= 100_000;
			}, "Must be 1 to 100,000"),
	]),
	budgetCadence: budgetCadenceEnum,
	budgetByPerson: z.boolean(),
	startDate: z.string().nullable(),
	deliveryDate: z.string().nullable(),
};

export type BudgetFieldValues = z.infer<z.ZodObject<typeof budgetFieldsSchema>>;

const CADENCES = [
	{ value: "total", label: "Total" },
	{ value: "monthly", label: "Each month" },
	{ value: "yearly", label: "Each year" },
] as const;

// Reads the surrounding `<Form>`: the host form holds these four fields and
// more, which a `control` prop could not type.
export function BudgetFields() {
	const { control } = useFormContext<BudgetFieldValues>();
	const cadence = useWatch({ control, name: "budgetCadence" });
	const byPerson = useWatch({ control, name: "budgetByPerson" });
	return (
		<div className="grid gap-4 border-t pt-3.5">
			{byPerson && (
				<p className="text-sm text-muted-foreground">
					Monthly, the sum of the shares
				</p>
			)}
			{/* Hidden, not unmounted: the type preset resets these fields, and a
			    field that never mounted ignores the reset. */}
			<div
				className={byPerson ? "hidden" : "grid grid-cols-2 items-start gap-4"}
			>
				<FormField
					control={control}
					name="budgetHours"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Budget, hours</FormLabel>
							<InputGroup>
								<FormControl>
									<InputGroupInput
										inputMode="decimal"
										placeholder="e.g. 400"
										{...field}
										value={field.value ?? ""}
									/>
								</FormControl>
								<FormMessage />
							</InputGroup>
						</FormItem>
					)}
				/>
				<FormField
					control={control}
					name="budgetCadence"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Budget covers</FormLabel>
							<Select
								value={field.value}
								onValueChange={field.onChange}
								items={CADENCES}
							>
								<FormControl>
									<SelectTrigger className="w-full">
										<SelectValue />
									</SelectTrigger>
								</FormControl>
								<SelectContent>
									{CADENCES.map((c) => (
										<SelectItem key={c.value} value={c.value}>
											{c.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormItem>
					)}
				/>
			</div>
			<FormField
				control={control}
				name="budgetByPerson"
				render={({ field }) => (
					<FormItem className="flex items-start justify-between gap-4">
						<div className="grid gap-0.5">
							<FormLabel>Budget for each person</FormLabel>
							<p className="text-sm text-muted-foreground">
								Set the shares on the Team tab.
							</p>
						</div>
						<FormControl>
							<Switch
								aria-label="Budget for each person"
								checked={field.value}
								onCheckedChange={field.onChange}
							/>
						</FormControl>
					</FormItem>
				)}
			/>
			<div className="grid grid-cols-2 items-start gap-4">
				<FormField
					control={control}
					name="startDate"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Start date</FormLabel>
							<DatePicker
								value={field.value}
								onValueChange={field.onChange}
								placeholder="No start date"
								clearable
							/>
							<FormMessage />
						</FormItem>
					)}
				/>
				{/* Only a total budget uses it (pace, graph end). A stored value stays. */}
				{cadence === "total" && !byPerson && (
					<FormField
						control={control}
						name="deliveryDate"
						render={({ field }) => (
							<FormItem>
								<FormLabel>Delivery date</FormLabel>
								<DatePicker
									value={field.value}
									onValueChange={field.onChange}
									placeholder="No delivery date"
									clearable
								/>
								<FormMessage />
							</FormItem>
						)}
					/>
				)}
			</div>
		</div>
	);
}

/** The two money fields, on every project type. The host form holds
 *  `budgetAmount` and `hourlyPrice` and shows this to people who may see money. */
export function MoneyFields() {
	const { control } = useFormContext<MoneyFieldValues>();
	return (
		<div className="grid items-start gap-4 border-t pt-3.5 sm:grid-cols-2">
			<FormField
				control={control}
				name="budgetAmount"
				render={({ field }) => (
					<FormItem>
						<FormLabel>Budget, amount</FormLabel>
						<InputGroup>
							<FormControl>
								<InputGroupInput
									inputMode="decimal"
									placeholder="e.g. 32000"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormMessage />
						</InputGroup>
					</FormItem>
				)}
			/>
			<FormField
				control={control}
				name="hourlyPrice"
				render={({ field }) => (
					<FormItem>
						<FormLabel>Default hourly price</FormLabel>
						<InputGroup>
							<FormControl>
								<InputGroupInput
									inputMode="decimal"
									placeholder="e.g. 85"
									{...field}
									value={field.value ?? ""}
								/>
							</FormControl>
							<FormMessage />
						</InputGroup>
						<p className="text-sm text-muted-foreground">PMs and admins only</p>
					</FormItem>
				)}
			/>
		</div>
	);
}

interface MoneyFieldValues {
	budgetAmount: string;
	hourlyPrice: string;
}
