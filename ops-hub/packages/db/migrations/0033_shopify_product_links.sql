CREATE TABLE "shopify_product_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"shopify_product_id" text NOT NULL,
	"shopify_updated_at" timestamp with time zone,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shopify_variant_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"shopify_variant_id" text NOT NULL,
	"inventory_item_id" text,
	"synced_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shopify_product_links" ADD CONSTRAINT "shopify_product_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_product_links" ADD CONSTRAINT "shopify_product_links_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_variant_links" ADD CONSTRAINT "shopify_variant_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_variant_links" ADD CONSTRAINT "shopify_variant_links_variant_id_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_product_links_product_uq" ON "shopify_product_links" USING btree ("tenant_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_product_links_shopify_uq" ON "shopify_product_links" USING btree ("tenant_id","shopify_product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_variant_links_variant_uq" ON "shopify_variant_links" USING btree ("tenant_id","variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_variant_links_shopify_uq" ON "shopify_variant_links" USING btree ("tenant_id","shopify_variant_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shopify_product_links TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.shopify_product_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shopify_product_links_tenant_isolation ON public.shopify_product_links
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shopify_variant_links TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.shopify_variant_links ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shopify_variant_links_tenant_isolation ON public.shopify_variant_links
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
