CREATE TABLE "pack_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"worker_id" uuid NOT NULL,
	"detail" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pack_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"packed_by" uuid NOT NULL,
	"packed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"photo_url" text NOT NULL,
	"handed_over_at" timestamp with time zone,
	"sealed" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pick_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pick_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"order_line_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"quantity" integer NOT NULL,
	"picked_quantity" integer DEFAULT 0 NOT NULL,
	"picked_by" uuid,
	"picked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "pack_errors" ADD CONSTRAINT "pack_errors_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pack_records" ADD CONSTRAINT "pack_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pick_batches" ADD CONSTRAINT "pick_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pick_lines" ADD CONSTRAINT "pick_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pick_lines" ADD CONSTRAINT "pick_lines_batch_id_pick_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."pick_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pack_errors_tenant_worker_idx" ON "pack_errors" USING btree ("tenant_id","worker_id");--> statement-breakpoint
CREATE INDEX "pack_records_tenant_order_idx" ON "pack_records" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "pack_records_tenant_packer_idx" ON "pack_records" USING btree ("tenant_id","packed_by");--> statement-breakpoint
CREATE INDEX "pick_batches_tenant_status_idx" ON "pick_batches" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE INDEX "pick_lines_tenant_batch_idx" ON "pick_lines" USING btree ("tenant_id","batch_id");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pack_errors TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.pack_errors ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY pack_errors_tenant_isolation ON public.pack_errors
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pack_records TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.pack_records ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY pack_records_tenant_isolation ON public.pack_records
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pick_batches TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.pick_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY pick_batches_tenant_isolation ON public.pick_batches
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON pick_lines TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.pick_lines ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY pick_lines_tenant_isolation ON public.pick_lines
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
