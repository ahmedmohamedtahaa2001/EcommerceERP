import type { DepositSetting } from "@saturn/contracts";
import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { TenantSettingsService } from "../../platform/settings/service";
import { applySavedMoney, DEPOSITS_KEY } from "./deposits";

/** Not at the courier yet: the amount to collect can still change. */
const BEFORE_THE_COURIER = ["pending", "validated", "on_hold", "confirmed", "allocated"];

export interface DepositSwitch {
  before: DepositSetting;
  after: DepositSetting;
  /** Orders whose amount to collect changed at once. */
  ordersChanged: number;
  /** Paid orders whose figures SATURN never read: asked of Shopify with the next sync. */
  ordersToRead: number;
}

/** The switch for deposits: off (every order as before) until the business turns it on. */
export class DepositService {
  private readonly settings: TenantSettingsService;
  constructor(private readonly pool: Pool) {
    this.settings = new TenantSettingsService(pool);
  }

  async get(tenantId: string): Promise<DepositSetting> {
    const value = await this.settings.get<{ enabled?: unknown } | null>(tenantId, DEPOSITS_KEY, null);
    return { enabled: value?.enabled === true };
  }

  /**
   * Turning it on also counts for orders that wait already. Turning it off
   * changes no order: a deposit taken off an amount stays off it, or the
   * customer would pay twice; such an order is then sent by hand.
   */
  async set(tenantId: string, enabled: boolean): Promise<DepositSwitch> {
    const before = await this.get(tenantId);
    // As the person who asks: the database checks their right too.
    await this.settings.set(tenantId, DEPOSITS_KEY, { enabled });
    const done = { before, after: { enabled }, ordersChanged: 0, ordersToRead: 0 };
    if (!enabled) return done;
    await runAsServer(async () => {
      const { ids, toRead } = await withOrg(this.pool, tenantId, async (c) => ({
        ids: (await c.query<{ id: string }>(
          `select o.id from orders o join shopify_order_imports i on i.organization_id = o.organization_id and i.order_id = o.id
            where o.organization_id = $1 and o.status = any($2) and i.received_minor > 0 order by o.id`, [tenantId, BEFORE_THE_COURIER])).rows.map((r) => r.id),
        toRead: (await c.query(
          `update shopify_order_imports i set facts_checked_at = null from orders o
            where i.organization_id = $1 and o.organization_id = $1 and o.id = i.order_id and o.status = any($2)
              and i.money_read_at is null and i.financial_status in ('paid', 'partially_paid')`, [tenantId, BEFORE_THE_COURIER])).rowCount ?? 0,
      }));
      done.ordersToRead = toRead;
      // One order at a time: each locks its order.
      for (const id of ids) {
        if ((await withOrg(this.pool, tenantId, (c) => applySavedMoney(c, tenantId, id))).changed) done.ordersChanged += 1;
      }
    });
    return done;
  }
}
