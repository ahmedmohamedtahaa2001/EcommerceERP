CREATE TABLE "pick_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"picked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pick_events" ADD CONSTRAINT "pick_events_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pick_events_tenant_worker_idx" ON "pick_events" USING btree ("tenant_id","worker_id","picked_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pick_events TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.pick_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY pick_events_tenant_isolation ON public.pick_events
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
