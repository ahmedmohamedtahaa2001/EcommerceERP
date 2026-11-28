ALTER TABLE "shopify_connections" ADD COLUMN "auth_type" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "client_secret" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "admin_token" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "token" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "token_scopes" text;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "last_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shopify_connections" ADD COLUMN "last_test_error" text;