CREATE TABLE "shopify_product_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"status" text NOT NULL,
	"fetched" integer DEFAULT 0 NOT NULL,
	"created_products" integer DEFAULT 0 NOT NULL,
	"updated_products" integer DEFAULT 0 NOT NULL,
	"created_variants" integer DEFAULT 0 NOT NULL,
	"updated_variants" integer DEFAULT 0 NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shopify_product_syncs" ADD CONSTRAINT "shopify_product_syncs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shopify_product_syncs_tenant_idx" ON "shopify_product_syncs" USING btree ("tenant_id","started_at");
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shopify_product_syncs TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.shopify_product_syncs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shopify_product_syncs_tenant_isolation ON public.shopify_product_syncs
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
