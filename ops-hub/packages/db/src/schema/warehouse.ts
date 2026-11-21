import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { tenants } from "./core";

/** A group of validated orders picked together (MR-13). */
export const pickBatches = pgTable(
  "pick_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** open → picked (all lines picked). */
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("pick_batches_tenant_status_idx").on(table.tenantId, table.status)],
);

/** One order line to pick in a batch. Quantity picked is tracked per worker (MR-16). */
export const pickLines = pgTable(
  "pick_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => pickBatches.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").notNull(),
    orderLineId: uuid("order_line_id").notNull(),
    variantId: uuid("variant_id").notNull(),
    sku: text("sku").notNull(),
    quantity: integer("quantity").notNull(),
    pickedQuantity: integer("picked_quantity").notNull().default(0),
    pickedBy: uuid("picked_by"),
    pickedAt: timestamp("picked_at", { withTimezone: true }),
  },
  (table) => [index("pick_lines_tenant_batch_idx").on(table.tenantId, table.batchId)],
);

/** A packed order: sealed only after every scan matched and a photo was taken (MR-14). */
export const packRecords = pgTable(
  "pack_records",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").notNull(),
    packedBy: uuid("packed_by").notNull(),
    packedAt: timestamp("packed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    photoUrl: text("photo_url").notNull(),
    /** Set when a scanner handed the parcel over to the courier (MR-15). */
    handedOverAt: timestamp("handed_over_at", { withTimezone: true }),
    sealed: boolean("sealed").notNull().default(true),
  },
  (table) => [
    index("pack_records_tenant_order_idx").on(table.tenantId, table.orderId),
    index("pack_records_tenant_packer_idx").on(table.tenantId, table.packedBy),
  ],
);

/** A rejected pack attempt: a scan that did not match the order (MR-14, MR-16). */
export const packErrors = pgTable(
  "pack_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    orderId: uuid("order_id").notNull(),
    workerId: uuid("worker_id").notNull(),
    detail: text("detail").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("pack_errors_tenant_worker_idx").on(table.tenantId, table.workerId)],
);

/** One row per pick, so each worker is credited for exactly what they picked (MR-16). */
export const pickEvents = pgTable(
  "pick_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    lineId: uuid("line_id").notNull(),
    workerId: uuid("worker_id").notNull(),
    quantity: integer("quantity").notNull(),
    pickedAt: timestamp("picked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("pick_events_tenant_worker_idx").on(table.tenantId, table.workerId, table.pickedAt)],
);
