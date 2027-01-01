import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Compares a store's own list of orders with SATURN's. It only reports: an
 * order that is missing here enters through its store's import, which knows
 * the buyer, the items and the money, never as an empty record made from a number.
 */
export class ReconcilerService {
  constructor(private readonly deps: { pool: Pool }) {}

  async reconcileOrders(
    tenantId: string,
    source: ReadonlyArray<{ externalOrderId: string; orderNumber?: string; status: string }>,
  ): Promise<{
    missing: { externalOrderId: string; orderNumber: string | null }[];
    conflicts: { externalOrderId: string; internal: string; source: string }[];
    unchanged: number;
  }> {
    const { rows } = await withOrg(this.deps.pool, tenantId, (client) => client.query<{ external_order_id: string; status: string }>(
      `select external_order_id, status from orders where organization_id = $1 and external_order_id = any($2::text[])`,
      [tenantId, source.map((s) => s.externalOrderId)]));
    const here = new Map(rows.map((r) => [r.external_order_id, r.status]));
    return {
      missing: source.filter((s) => !here.has(s.externalOrderId)).map((s) => ({ externalOrderId: s.externalOrderId, orderNumber: s.orderNumber ?? null })),
      conflicts: source.flatMap((s) => {
        const internal = here.get(s.externalOrderId);
        return internal !== undefined && internal !== s.status ? [{ externalOrderId: s.externalOrderId, internal, source: s.status }] : [];
      }),
      unchanged: source.filter((s) => here.get(s.externalOrderId) === s.status).length,
    };
  }
}
