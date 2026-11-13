import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { tenants } from "./core";
import { orders } from "./orders";

/** One Shopify store linked to a business. Orders arrive by webhook. */
export const shopifyConnections = pgTable(
  "shopify_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** e.g. `my-store.myshopify.com`, lower case. */
    shopDomain: text("shop_domain").notNull(),
    /** Shopify's webhook signing secret; used to verify every incoming order. */
    webhookSecret: text("webhook_secret").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("shopify_connections_tenant_uq").on(table.tenantId)],
);

/**
 * Every Shopify order the webhook received, and what happened to it. A
 * failure (unknown SKU, bad phone) is kept here so it can be fixed and
 * retried instead of being lost.
 */
export const shopifyOrderImports = pgTable(
  "shopify_order_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    shopifyOrderId: text("shopify_order_id").notNull(),
    /** Shopify's display number, e.g. `#1001`. */
    shopifyOrderName: text("shopify_order_name"),
    /** `imported` | `failed`. */
    status: text("status").notNull(),
    /** Problem code when failed, e.g. `unknown-sku`. */
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    orderId: uuid("order_id").references(() => orders.id, {
      onDelete: "set null",
    }),
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").notNull().default(1),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("shopify_order_imports_order_uq").on(
      table.tenantId,
      table.shopifyOrderId,
    ),
    index("shopify_order_imports_status_idx").on(table.tenantId, table.status),
  ],
);
