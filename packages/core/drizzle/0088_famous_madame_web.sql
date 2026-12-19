CREATE TYPE "public"."project_budget_cadence" AS ENUM('total', 'monthly', 'yearly');--> statement-breakpoint
CREATE TABLE "project_budget_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"threshold" integer NOT NULL,
	"window_start" text NOT NULL,
	"notified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_budget_alert_unq" UNIQUE("project_id","threshold","window_start")
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "budget_cadence" "project_budget_cadence" DEFAULT 'total' NOT NULL;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "start_date" text;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "delivery_date" text;--> statement-breakpoint
ALTER TABLE "project_budget_alert" ADD CONSTRAINT "project_budget_alert_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_budget_alert" ADD CONSTRAINT "project_budget_alert_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;