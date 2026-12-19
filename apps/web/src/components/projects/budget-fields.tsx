import { budgetCadenceEnum } from "@farmer/core/schema";
import { useFormContext } from "react-hook-form";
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
	return (
		<div className="grid gap-4 border-t pt-3.5">
			<div className="grid grid-cols-2 items-start gap-4">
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
			</div>
		</div>
	);
}
