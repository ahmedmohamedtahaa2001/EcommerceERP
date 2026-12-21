import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";

/**
 * Generic reconciler for connectors (roadmap P2-S8-T03): pull the
 * authoritative list from the source, diff it against the internal table
 * and apply the rules — import what is missing, flag conflicts, and never
 * overwrite stock from the source.
 */
export class ReconcilerService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
    },
  ) {}

  async reconcileOrders(
    tenantId: string,
    source: { externalOrderId: string; orderNumber: string; status: string }[],
  ): Promise<{
    imported: number;
    restored: number;
    conflicts: { externalOrderId: string; internal: string; source: string }[];
    unchanged: number;
  }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      let imported = 0;
      let unchanged = 0;
      const conflicts: {
        externalOrderId: string;
        internal: string;
        source: string;
      }[] = [];

      for (const row of source) {
        const existing = await client.query<{ id: string; status: string }>(
          `select id, status from orders
            where organization_id=$1 and external_order_id=$2`,
          [tenantId, row.externalOrderId],
        );
        const found = existing.rows[0];

        if (!found) {
          // Missing on our side: re-import a minimal order.
          await client.query(
            `insert into orders
               (organization_id, order_number, customer_id, status, channel, external_order_id, currency)
             select $1,$2,c.id,$3,'connector',$4,
                    (select default_currency from organizations where id = $1)
               from customers c
              where c.organization_id=$1
              limit 1`,
            [tenantId, row.orderNumber, row.status, row.externalOrderId],
          );
          imported++;
          continue;
        }

        if (found.status !== row.status) {
          // A conflict: the source says one thing, we say another. Record
          // it and let a human decide — the reconciler never overwrites.
          conflicts.push({
            externalOrderId: row.externalOrderId,
            internal: found.status,
            source: row.status,
          });
          continue;
        }
        unchanged++;
      }

      return { imported, restored: 0, conflicts, unchanged };
    });
  }

  /**
   * Restores a row that was deleted locally by pulling it from the source.
   * Stock is never touched: the source says nothing about our stock.
   */
  async restoreDeletedOrder(
    tenantId: string,
    sourceOrder: {
      externalOrderId: string;
      orderNumber: string;
      status: string;
    },
  ): Promise<{ restored: boolean; orderId: string | null }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const existing = await client.query<{ id: string }>(
        `select id from orders where organization_id=$1 and external_order_id=$2`,
        [tenantId, sourceOrder.externalOrderId],
      );
      if (existing.rows[0]) {
        return { restored: false, orderId: existing.rows[0].id };
      }
      const customer = await client.query<{ id: string }>(
        `select id from customers where organization_id=$1 limit 1`,
        [tenantId],
      );
      if (!customer.rows[0]) {
        return { restored: false, orderId: null };
      }
      const id = randomUUID();
      await client.query(
        `insert into orders
           (id, organization_id, order_number, customer_id, status, channel, external_order_id, currency)
         values ($1,$2,$3,$4,$5,'connector',$6,
                 (select default_currency from organizations where id = $2))`,
        [
          id,
          tenantId,
          sourceOrder.orderNumber,
          customer.rows[0].id,
          sourceOrder.status,
          sourceOrder.externalOrderId,
        ],
      );
      return { restored: true, orderId: id };
    });
  }
}
