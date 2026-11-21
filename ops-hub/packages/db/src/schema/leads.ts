import {
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { tenants } from "./core";

/**
 * A sales inquiry before (or instead of) an order (MR-05). Stages follow
 * the lead-to-order flow: new → assigned → in_contact → qualified →
 * follow_up → quote → order_created → payment_pending → won | lost.
 */
export const leads = pgTable(
  "leads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Where the inquiry came from: whatsapp, instagram, web, phone, email. */
    channel: text("channel").notNull(),
    customerId: uuid("customer_id"),
    productInterest: text("product_interest"),
    stage: text("stage").notNull().default("new"),
    assigneeId: uuid("assignee_id"),
    /** Set when the lead is won; links the lead to its order. */
    orderId: uuid("order_id"),
    /** Required when the lead is lost: purchased_elsewhere, price, stock, delivery, no_response. */
    lostReason: text("lost_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("leads_tenant_created_idx").on(table.tenantId, table.createdAt.desc(), table.id.desc()),
    index("leads_tenant_stage_idx").on(table.tenantId, table.stage),
    index("leads_tenant_assignee_idx").on(table.tenantId, table.assigneeId),
  ],
);
