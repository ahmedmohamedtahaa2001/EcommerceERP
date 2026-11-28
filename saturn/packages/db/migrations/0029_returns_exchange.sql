ALTER TABLE "returns" ADD COLUMN "exchange_variant_id" uuid;--> statement-breakpoint
ALTER TABLE "returns" ADD COLUMN "exchange_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "returns" ADD COLUMN "exchange_location_id" uuid;