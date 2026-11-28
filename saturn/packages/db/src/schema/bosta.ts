import {
  boolean,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { tenants } from "./core";

/** A business's Bosta account, used to follow its deliveries. */
export const bostaConnections = pgTable(
  "bosta_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** Bosta API key (sent as the raw `Authorization` header). Never returned by the API. */
    apiKey: text("api_key").notNull(),
    /** Generated here; set as the webhook's Authorization value in Bosta's dashboard. */
    webhookSecret: text("webhook_secret").notNull(),
    active: boolean("active").notNull().default(true),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastSyncError: text("last_sync_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("bosta_connections_tenant_uq").on(table.tenantId)],
);
