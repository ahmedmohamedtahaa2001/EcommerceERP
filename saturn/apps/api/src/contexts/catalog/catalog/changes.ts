import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { ProductNotFoundError } from "./errors";

/** How long a change stays on record. */
export const CHANGES_KEPT_DAYS = 90;
const PAGE = 50;

export interface CatalogChange {
  id: string;
  /** Null when the product itself changed. */
  sku: string | null;
  field: string;
  before: string | null;
  after: string | null;
  /** For prices. */
  currency: string | null;
  /** `program`: an API key or a background job. */
  source: "person" | "shopify" | "program";
  by: string | null;
  createdAt: Date;
}

/** Reads what the database triggers wrote (migration `catalog_changes`). Nothing here changes a product. */
export class CatalogChangeService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string, productId: string, before?: string): Promise<{ changes: CatalogChange[]; next: string | null }> {
    if (!/^[0-9a-f-]{36}$/i.test(productId)) throw new ProductNotFoundError();
    return withOrg(this.pool, tenantId, async (c) => {
      if ((await c.query("select 1 from products where organization_id = $1 and id = $2", [tenantId, productId])).rowCount === 0) throw new ProductNotFoundError();
      const { rows } = await c.query(
        `select id, sku, field, old_value, new_value, currency, source, created_at, app_member_name(organization_id, changed_by) as by
           from catalog_changes
          where organization_id = $1 and product_id = $2 and ($3::bigint is null or id < $3)
          order by id desc limit $4`,
        [tenantId, productId, before && /^\d{1,18}$/.test(before) ? before : null, PAGE + 1]);
      return {
        changes: rows.slice(0, PAGE).map((r) => ({
          id: String(r.id), sku: r.sku, field: r.field, before: r.old_value, after: r.new_value, currency: r.currency,
          source: r.source, by: r.by, createdAt: r.created_at,
        })),
        next: rows.length > PAGE ? String(rows[PAGE - 1].id) : null,
      };
    });
  }

  async prune(): Promise<number> {
    return runAsServer(async () =>
      (await this.pool.query("delete from catalog_changes where created_at < now() - make_interval(days => $1)", [CHANGES_KEPT_DAYS])).rowCount ?? 0);
  }
}
