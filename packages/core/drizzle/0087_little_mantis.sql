CREATE TYPE "public"."absence_holiday_source" AS ENUM('farmer', 'absence_io');--> statement-breakpoint
CREATE TYPE "public"."absence_manual_mode" AS ENUM('redirect', 'allowed');--> statement-breakpoint
CREATE TABLE "absence_io_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"key_id" text NOT NULL,
	"api_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"connected_by_user_id" text,
	"sync_start" text NOT NULL,
	"manual_mode" "absence_manual_mode" DEFAULT 'redirect' NOT NULL,
	"holiday_source" "absence_holiday_source" DEFAULT 'farmer' NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_counts" jsonb,
	"last_error" text,
	"unmatched" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"held_back" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"holidays" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"holidays_fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_io_connection_org_unq" UNIQUE("organization_id")
);
--> statement-breakpoint
CREATE TABLE "absence_io_reason" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"reason_id" text NOT NULL,
	"reason_name" text NOT NULL,
	"task_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "absence_io_reason_org_reason_unq" UNIQUE("organization_id","reason_id")
);
--> statement-breakpoint
ALTER TABLE "time_entry" ADD COLUMN "absence_io_id" text;--> statement-breakpoint
ALTER TABLE "absence_io_connection" ADD CONSTRAINT "absence_io_connection_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_io_connection" ADD CONSTRAINT "absence_io_connection_connected_by_user_id_user_id_fk" FOREIGN KEY ("connected_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_io_reason" ADD CONSTRAINT "absence_io_reason_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "absence_io_reason" ADD CONSTRAINT "absence_io_reason_task_id_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."task"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "absence_io_reason_task_idx" ON "absence_io_reason" USING btree ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "te_absence_io_uidx" ON "time_entry" USING btree ("organization_id","user_id","absence_io_id","date") WHERE "time_entry"."absence_io_id" is not null;