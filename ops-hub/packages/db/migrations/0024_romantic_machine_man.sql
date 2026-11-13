CREATE TABLE "shopify_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shop_domain" text NOT NULL,
	"webhook_secret" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shopify_order_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shopify_order_id" text NOT NULL,
	"shopify_order_name" text,
	"status" text NOT NULL,
	"error_code" text,
	"error_detail" text,
	"order_id" uuid,
	"payload" jsonb NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD CONSTRAINT "shopify_connections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_order_imports" ADD CONSTRAINT "shopify_order_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shopify_order_imports" ADD CONSTRAINT "shopify_order_imports_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_connections_tenant_uq" ON "shopify_connections" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shopify_order_imports_order_uq" ON "shopify_order_imports" USING btree ("tenant_id","shopify_order_id");--> statement-breakpoint
CREATE INDEX "shopify_order_imports_status_idx" ON "shopify_order_imports" USING btree ("tenant_id","status");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON shopify_connections TO ops_hub_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON shopify_order_imports TO ops_hub_app;--> statement-breakpoint
ALTER TABLE public.shopify_connections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.shopify_order_imports ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY shopify_connections_tenant_isolation ON public.shopify_connections
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());--> statement-breakpoint
CREATE POLICY shopify_order_imports_tenant_isolation ON public.shopify_order_imports
  USING (tenant_id = public.current_tenant_id())
  WITH CHECK (tenant_id = public.current_tenant_id());
