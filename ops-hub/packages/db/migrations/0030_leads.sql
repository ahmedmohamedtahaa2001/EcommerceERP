CREATE TABLE "leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"customer_id" uuid,
	"product_interest" text,
	"stage" text DEFAULT 'new' NOT NULL,
	"assignee_id" uuid,
	"order_id" uuid,
	"lost_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leads_tenant_stage_idx" ON "leads" USING btree ("tenant_id","stage");--> statement-breakpoint
CREATE INDEX "leads_tenant_assignee_idx" ON "leads" USING btree ("tenant_id","assignee_id");;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON leads TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY leads_tenant_isolation ON public.leads
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
