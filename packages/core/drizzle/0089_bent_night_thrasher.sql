CREATE TABLE "project_share" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"month" text NOT NULL,
	"share_pct" integer,
	"flexible" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_share_unq" UNIQUE("project_id","user_id","month"),
	CONSTRAINT "project_share_pct_range" CHECK ("project_share"."share_pct" is null or ("project_share"."share_pct" >= 0 and "project_share"."share_pct" <= 100)),
	CONSTRAINT "project_share_fixed_has_pct" CHECK ("project_share"."flexible" = true or "project_share"."share_pct" is not null)
);
--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "budget_by_person" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_share" ADD CONSTRAINT "project_share_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_share" ADD CONSTRAINT "project_share_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_share" ADD CONSTRAINT "project_share_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_share_org_idx" ON "project_share" USING btree ("organization_id","project_id");