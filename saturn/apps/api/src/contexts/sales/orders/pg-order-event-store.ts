import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";

import type { OrderEventRecord, OrderEventSource, OrderEventStore } from "./types";

interface OrderEventRow {
  id: string;
  organization_id: string;
  order_id: string;
  event_type: string;
  from_status: string | null;
  to_status: string | null;
  note: string | null;
  customer_visible: boolean;
  actor_type: string | null;
  actor_id: string | null;
  actor_name?: string | null;
  source: string | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
  recorded_at?: Date;
}

function toRecord(row: OrderEventRow): OrderEventRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    orderId: row.order_id,
    eventType: row.event_type,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    note: row.note,
    customerVisible: row.customer_visible,
    actorType: row.actor_type,
    actorId: row.actor_id,
    actorName: row.actor_name ?? null,
    source: (row.source as OrderEventSource | null) ?? null,
    implied: row.metadata?.implied === true,
    ...(row.metadata?.flow === true ? { automated: true } : {}),
    ...(typeof row.metadata?.cancelReason === "string" ? { cancelReason: row.metadata.cancelReason } : {}),
    ...(typeof row.metadata?.callResult === "string" ? { callResult: row.metadata.callResult } : {}),
    ...(typeof row.metadata?.nextCallAt === "string" ? { nextCallAt: row.metadata.nextCallAt } : {}),
    createdAt: row.created_at,
    ...(row.recorded_at ? { recordedAt: row.recorded_at } : {}),
  };
}

export class PgOrderEventStore implements OrderEventStore {
  constructor(private readonly pool: Pool) {}

  async list(
    tenantId: string,
    orderId: string,
    filter: { customerVisible?: boolean },
  ): Promise<OrderEventRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["e.organization_id = $1", "e.order_id = $2"];
      const params: unknown[] = [tenantId, orderId];
      if (filter.customerVisible !== undefined) {
        params.push(filter.customerVisible);
        conditions.push(`e.customer_visible = $${params.length}`);
      }
      const result = await client.query<OrderEventRow>(
        `select e.*,
                case when e.actor_type = 'user' then app_member_name(e.organization_id, e.actor_id) end as actor_name
           from order_events e
          where ${conditions.join(" and ")}
          -- Events at the same moment (a courier's steps at its one time, a
          -- Shopify time clamped to the placing time) keep the order they
          -- were written in.
          order by e.created_at asc, e.recorded_at asc, e.id asc`,
        params,
      );
      return result.rows.map(toRecord);
    });
  }

  async addNote(
    tenantId: string,
    orderId: string,
    note: string,
    customerVisible: boolean,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<OrderEventRecord> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<OrderEventRow>(
        `insert into order_events
           (organization_id, order_id, event_type, note, customer_visible, actor_type, actor_id, source)
         values ($1, $2, 'note', $3, $4, $5, $6, coalesce($5, 'system'))
         returning *`,
        [
          tenantId,
          orderId,
          note,
          customerVisible,
          actor?.type ?? null,
          actor?.id ?? null,
        ],
      );
      return toRecord(result.rows[0]!);
    });
  }

  async addAutomatedNote(tenantId: string, orderId: string, note: string, step: string): Promise<void> {
    await withOrg(this.pool, tenantId, (client) => client.query(
      `insert into order_events (organization_id, order_id, event_type, note, customer_visible, source, metadata)
       select $1, $2, 'note', $3, false, 'system', $4::jsonb
        where not exists (select 1 from order_events where organization_id = $1 and order_id = $2 and event_type = 'note' and metadata @> $4::jsonb)`,
      [tenantId, orderId, note, JSON.stringify({ flow: true, step })]));
  }
}
