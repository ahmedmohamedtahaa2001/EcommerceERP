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
import { products, variants } from "./catalog";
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
    /**
     * Admin API link. Null = not configured (webhook-only connection).
     * `dev_dashboard` uses client credentials; `legacy_token` a pasted
     * custom-app `shpat_` token.
     */
    authType: text("auth_type"),
    clientId: text("client_id"),
    /** Dev Dashboard client secret. Never returned by the API. */
    clientSecret: text("client_secret"),
    /** Legacy custom-app token (`shpat_…`). Never returned by the API. */
    adminToken: text("admin_token"),
    /** Cached access token from the last successful grant. Never returned by the API. */
    token: text("token"),
    tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
    /** The scopes Shopify reported the token carries. */
    tokenScopes: text("token_scopes"),
    lastTestAt: timestamp("last_test_at", { withTimezone: true }),
    lastTestError: text("last_test_error"),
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

/**
 * One row per "import products from Shopify" run. The report (counts and
 * problems) is kept here so the console can show the result of the last run
 * and later tasks can see the history; the run itself never holds secrets.
 */
export const shopifyProductSyncs = pgTable(
  "shopify_product_syncs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** `running` | `success` | `failed`. */
    status: text("status").notNull(),
    /** Shopify products seen by the fetch. */
    fetched: integer("fetched").notNull().default(0),
    createdProducts: integer("created_products").notNull().default(0),
    updatedProducts: integer("updated_products").notNull().default(0),
    createdVariants: integer("created_variants").notNull().default(0),
    updatedVariants: integer("updated_variants").notNull().default(0),
    /** Non-fatal per-item problems: `{ code, shopifyVariantId?, detail? }`. */
    problems: jsonb("problems").$type<unknown[]>().notNull().default([]),
    /** Run-level failure message; empty on success. */
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("shopify_product_syncs_tenant_idx").on(
      table.tenantId,
      table.startedAt,
    ),
  ],
);

/**
 * Links one ERP product to one Shopify product. `syncedAt` is the moment both
 * sides last agreed; a side that changed after it is pending and gets pushed
 * or pulled on the next run (conflicts resolve by the newer change).
 */
export const shopifyProductLinks = pgTable(
  "shopify_product_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    shopifyProductId: text("shopify_product_id").notNull(),
    /** Shopify's `updatedAt` as of the last sync. */
    shopifyUpdatedAt: timestamp("shopify_updated_at", { withTimezone: true }),
    /** Hash of the Shopify-side content as of the last sync; a change means Shopify was edited. */
    shopifyHash: text("shopify_hash"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("shopify_product_links_product_uq").on(
      table.tenantId,
      table.productId,
    ),
    uniqueIndex("shopify_product_links_shopify_uq").on(
      table.tenantId,
      table.shopifyProductId,
    ),
  ],
);

/** Links one ERP variant to one Shopify variant and its inventory item. */
export const shopifyVariantLinks = pgTable(
  "shopify_variant_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id")
      .notNull()
      .references(() => variants.id, { onDelete: "cascade" }),
    shopifyVariantId: text("shopify_variant_id").notNull(),
    inventoryItemId: text("inventory_item_id"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex("shopify_variant_links_variant_uq").on(
      table.tenantId,
      table.variantId,
    ),
    uniqueIndex("shopify_variant_links_shopify_uq").on(
      table.tenantId,
      table.shopifyVariantId,
    ),
  ],
);
