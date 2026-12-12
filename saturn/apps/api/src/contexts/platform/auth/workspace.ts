import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * The business a signed-in account belongs to and the store linked to it.
 * Sent with the session so every device shows the same account → store link,
 * whatever the person's permissions (no secret is ever included).
 */
export interface Workspace {
  businessName: string;
  store: {
    platform: "shopify";
    shopDomain: string;
    active: boolean;
    connectedAt: string;
  } | null;
}

export type WorkspaceLookup = (tenantId: string) => Promise<Workspace | null>;

export function pgWorkspaceLookup(pool: Pool): WorkspaceLookup {
  return (tenantId) =>
    withOrg(pool, tenantId, async (client) => {
      const r = await client.query<{
        name: string;
        shop_domain: string | null;
        active: boolean | null;
        created_at: Date | null;
      }>(
        `select o.name, s.shop_domain, s.active, s.created_at
           from organizations o
           left join shopify_connections s on s.organization_id = o.id
          where o.id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      if (!row) return null;
      return {
        businessName: row.name,
        store:
          row.shop_domain !== null
            ? {
                platform: "shopify",
                shopDomain: row.shop_domain,
                active: row.active ?? false,
                connectedAt: (row.created_at ?? new Date()).toISOString(),
              }
            : null,
      };
    });
}
