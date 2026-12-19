import { openField, sealField } from "../../connections/vault";
import { withOrg } from "../../../../infrastructure/supabase/with-org";

import type { Pool } from "pg";

import {
  ShopifyAdminAuthError,
  requestClientCredentialsToken,
} from "./admin-auth";

interface ConnectionRow {
  shop_domain: string;
  auth_type: string | null;
  client_id: string | null;
  client_secret: string | null;
  admin_token: string | null;
  token: string | null;
  token_expires_at: Date | null;
}

/**
 * Hands out an Admin API access token for a business's Shopify connection:
 * the pasted legacy token as-is, or a client-credentials grant for a Dev
 * Dashboard app, cached in the database and renewed transparently when it
 * is within a minute of expiring (Shopify reports a 24-hour lifetime).
 */
export class AdminTokenManager {
  constructor(
    private readonly pool: Pool,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** Lookups in progress, per business; concurrent callers share one. */
  private readonly inFlight = new Map<string, Promise<string>>();

  /**
   * The current token. Read from the database every time (a disconnected
   * store is noticed at once), but concurrent callers for one business share
   * a single lookup, so two syncs never both renew the token.
   */
  getAccessToken(tenantId: string, now: Date = new Date()): Promise<string> {
    const pending = this.inFlight.get(tenantId);
    if (pending) return pending;
    const lookup = this.lookup(tenantId, now).finally(() => {
      this.inFlight.delete(tenantId);
    });
    this.inFlight.set(tenantId, lookup);
    return lookup;
  }

  private async lookup(tenantId: string, now: Date): Promise<string> {
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ConnectionRow>(
        `select shop_domain, auth_type, client_id, client_secret, admin_token,
                token, token_expires_at
           from shopify_connections where organization_id = $1 and active`,
        [tenantId],
      );
      const found = r.rows[0];
      return found
        ? {
            ...found,
            client_secret: openField(found.client_secret),
            admin_token: openField(found.admin_token),
            token: openField(found.token),
          }
        : null;
    });
    if (!row || row.auth_type === null) {
      throw new ShopifyAdminAuthError(
        "The Shopify Admin API is not configured for this store.",
      );
    }
    if (row.auth_type === "legacy_token") {
      if (!row.admin_token) {
        throw new ShopifyAdminAuthError(
          "The stored legacy token is missing; reconnect the store.",
        );
      }
      return row.admin_token;
    }
    if (
      row.token &&
      row.token_expires_at &&
      row.token_expires_at.getTime() - 60_000 > now.getTime()
    ) {
      return row.token;
    }
    if (!row.client_id || !row.client_secret) {
      throw new ShopifyAdminAuthError(
        "The stored Dev Dashboard credentials are incomplete; reconnect the store.",
      );
    }
    const granted = await requestClientCredentialsToken(
      {
        shop: row.shop_domain,
        clientId: row.client_id,
        clientSecret: row.client_secret,
      },
      this.fetchImpl,
    );
    const expiresAt = new Date(now.getTime() + granted.expiresIn * 1000);
    await withOrg(this.pool, tenantId, async (client) => {
      await client.query(
        `update shopify_connections
            set token = $2, token_expires_at = $3, token_scopes = $4,
                updated_at = now()
          where organization_id = $1 and active`,
        [tenantId, sealField(granted.accessToken), expiresAt, granted.scopes],
      );
    });
    return granted.accessToken;
  }
}
