import { openField, sealField } from "../../connections/vault";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { resolveGovernorate } from "@saturn/domain";
import { DomainError, normalizePhone } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import { followStoreCurrency, type CurrencyChange } from "../../../platform/company/business-currency";
import { IdempotencyConflictError } from "../../../sales/orders/errors";
import { defaultDueAt } from "../../../sales/orders/exception-sla";
import type { OrderService } from "../../../sales/orders/service";
import {
  fetchShopInfo,
  LEGACY_TOKEN_PATTERN,
  requestClientCredentialsToken,
  verifyLegacyToken,
} from "./admin-auth";
import {
  decimalToMinor,
  fresherPayload,
  lineSku,
  mapShopifyOrder,
  orderLineItems,
  sameLines,
  sizeKnown,
  verifyShopifyHmac,
  type LineFact,
  type ShopifyOrderPayload,
} from "./inbound";
import { addressHash, productMatcher, withProductIds, type ShopifyDifference, withSaturnSkus } from "./order-link";
import { IncompleteReadError } from "./read-all";

/** Order states whose items may still change: the order has to pass its check (again) before it is packed. */
const LINES_EDITABLE = new Set(["pending", "on_hold"]);

/** What refreshing an imported order from Shopify changed. */
export interface OrderRefresh {
  address: boolean;
  lines: "same" | "replaced" | "noted";
}

export class ShopifySettingsError extends DomainError {
  readonly statusCode = 422;
  constructor(message: string) {
    super("invalid-request", message);
  }
}

export class ShopifyNotConnectedError extends DomainError {
  readonly statusCode = 404;
  constructor() {
    super("shopify-not-connected", "No Shopify store is connected.");
  }
}

export class ShopifyImportNotFoundError extends DomainError {
  readonly statusCode = 404;
  constructor() {
    super("shopify-import-not-found", "Shopify order import not found.");
  }
}

/**
 * The connection as shown to people. No secret or token is ever returned.
 * The client ID is: it is a public app identifier, and the settings screen
 * needs it so a saved connection reopens filled in.
 */
export interface ShopifyConnectionView {
  /** Only right after a save: the business currency was changed to the store's. */
  businessCurrencyChange?: CurrencyChange;
  shopDomain: string;
  active: boolean;
  /** When Shopify said SATURN's app was removed from the store (the link is then off); null while installed. */
  uninstalledAt: string | null;
  hasWebhookSecret: boolean;
  /** `dev_dashboard` | `legacy_token` | null (null = webhook-only connection). */
  authType: "dev_dashboard" | "legacy_token" | null;
  clientId: string | null;
  hasClientCredentials: boolean;
  hasAdminToken: boolean;
  /** The scopes Shopify reported the token carries. */
  scopes: string | null;
  lastTestAt: string | null;
  lastTestError: string | null;
  /** The shop's own currency as Shopify last reported it (link check or product sync); null until read. */
  shopCurrency: string | null;
  shopCurrencySeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShopifyOrderImport {
  id: string;
  shopifyOrderId: string;
  shopifyOrderName: string | null;
  status: "imported" | "failed";
  errorCode: string | null;
  errorDetail: string | null;
  orderId: string | null;
  attempts: number;
  receivedAt: string;
  updatedAt: string;
}

/** `error_code` of an order Shopify gave only in part: it is read again from Shopify by its id. */
export const ORDER_INCOMPLETE = "shopify-order-incomplete";

/** Reads one order from Shopify, every item of it, or throws. */
export type WholeOrderReader = (tenantId: string, shopifyOrderId: string) => Promise<ShopifyOrderPayload>;

export type WebhookOutcome =
  | { kind: "not-connected" }
  | { kind: "bad-signature" }
  | { kind: "ignored"; topic: string }
  | { kind: "processed"; import: ShopifyOrderImport };

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** "https://My-Store.myshopify.com/admin" → "my-store.myshopify.com". */
export function normalizeShopDomain(input: string): string {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]!;
  if (!SHOP_DOMAIN.test(host)) {
    throw new ShopifySettingsError(
      "Enter the store's myshopify.com address, e.g. my-store.myshopify.com.",
    );
  }
  return host;
}

interface ImportRow {
  id: string;
  shopify_order_id: string;
  shopify_order_name: string | null;
  status: "imported" | "failed";
  error_code: string | null;
  error_detail: string | null;
  order_id: string | null;
  attempts: number;
  received_at: Date;
  updated_at: Date;
}

function toImport(row: ImportRow): ShopifyOrderImport {
  return {
    id: row.id,
    shopifyOrderId: row.shopify_order_id,
    shopifyOrderName: row.shopify_order_name,
    status: row.status,
    errorCode: row.error_code,
    // Never the customer's number: people without customer rights read this list.
    errorDetail: row.error_detail?.replace(/(valid Egyptian mobile number): .*$/s, "$1") ?? null,
    orderId: row.order_id,
    attempts: row.attempts,
    receivedAt: row.received_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const IMPORT_COLUMNS = `id, shopify_order_id, shopify_order_name, status, error_code,
  error_detail, order_id, attempts, received_at, updated_at`;

/** The Admin API part of a save request, after validation. */
interface AdminAuthInput {
  authType: "dev_dashboard" | "legacy_token";
  clientId: string | null;
  /** Empty string = keep the stored one (null = none stored yet). */
  clientSecret: string | null;
  legacyToken: string | null;
}

/** What gets written to the admin-auth columns after a successful verification. */
interface AdminAuthFields {
  authType: "dev_dashboard" | "legacy_token";
  clientId: string | null;
  clientSecret: string | null;
  adminToken: string | null;
  token: string | null;
  tokenExpiresAt: Date | null;
  tokenScopes: string | null;
  lastTestAt: Date;
  lastTestError: string | null;
  /** The shop's currency read during the check (null if Shopify didn't say). */
  shopCurrency: string | null;
}

function validateAdminAuthInput(input: {
  shopDomain?: unknown;
  webhookSecret?: unknown;
  active?: unknown;
  adminAuth?: unknown;
}): AdminAuthInput | null {
  if (input.adminAuth === undefined) return null;
  if (typeof input.adminAuth !== "object" || input.adminAuth === null) {
    throw new ShopifySettingsError("adminAuth must be an object.");
  }
  const raw = input.adminAuth as Record<string, unknown>;
  if (raw.authType !== "dev_dashboard" && raw.authType !== "legacy_token") {
    throw new ShopifySettingsError(
      'adminAuth.authType must be "dev_dashboard" or "legacy_token".',
    );
  }
  const clientId =
    typeof raw.clientId === "string" ? raw.clientId.trim() : null;
  const clientSecret =
    typeof raw.clientSecret === "string" ? raw.clientSecret.trim() : null;
  const legacyToken =
    typeof raw.legacyToken === "string" ? raw.legacyToken.trim() : null;
  if (raw.authType === "dev_dashboard") {
    if (!clientId) {
      throw new ShopifySettingsError("The Shopify client ID is required.");
    }
    if (legacyToken !== null) {
      throw new ShopifySettingsError(
        "A legacy token cannot be set on a Dev Dashboard connection.",
      );
    }
  } else if (clientId !== null || clientSecret !== null) {
    throw new ShopifySettingsError(
      "Client credentials cannot be set on a legacy-token connection.",
    );
  }
  return { authType: raw.authType, clientId, clientSecret, legacyToken };
}

/**
 * The database refused a value of the order (an amount too large to store,
 * say). Trying again cannot help, so it is kept as this order's reason rather
 * than thrown, which would hide it and stop the orders after it.
 */
function refusedValue(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== "22003" && code !== "22P02") return null;
  return { status: "failed" as const, orderId: null, code: "shopify-bad-value", detail: "A value in the order cannot be stored (for example, an amount that is too large)." };
}

export class ShopifyService {
  constructor(
    private readonly pool: Pool,
    private readonly orders: OrderService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private readWhole: WholeOrderReader | null = null;

  /** The order import gives its way of reading one order here, for retries. */
  useOrderReader(reader: WholeOrderReader): void {
    this.readWhole = reader;
  }

  async getConnection(tenantId: string): Promise<ShopifyConnectionView | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        shop_domain: string;
        active: boolean;
        webhook_secret: string;
        auth_type: string | null;
        client_id: string | null;
        client_secret: string | null;
        admin_token: string | null;
        token_scopes: string | null;
        last_test_at: Date | null;
        last_test_error: string | null;
        uninstalled_at: Date | null;
        shop_currency: string | null;
        shop_currency_seen_at: Date | null;
        created_at: Date;
        updated_at: Date;
      }>(
        `select shop_domain, active, webhook_secret, auth_type, client_id,
                client_secret, admin_token, token_scopes, last_test_at,
                last_test_error, uninstalled_at, shop_currency, shop_currency_seen_at,
                created_at, updated_at
           from shopify_connections where organization_id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      if (!row) return null;
      return {
        shopDomain: row.shop_domain,
        active: row.active,
        uninstalledAt: row.uninstalled_at?.toISOString() ?? null,
        hasWebhookSecret: row.webhook_secret !== "",
        authType: (row.auth_type as ShopifyConnectionView["authType"]) ?? null,
        clientId: row.client_id,
        hasClientCredentials:
          row.client_id !== null && row.client_secret !== null,
        hasAdminToken: row.admin_token !== null,
        scopes: row.token_scopes,
        lastTestAt: row.last_test_at?.toISOString() ?? null,
        lastTestError: row.last_test_error,
        shopCurrency: row.shop_currency,
        shopCurrencySeenAt: row.shop_currency_seen_at?.toISOString() ?? null,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      };
    });
  }

  /** Creates or updates the link. A secret left out keeps the saved one. Admin API credentials are verified with Shopify before anything is saved. */
  async saveConnection(
    tenantId: string,
    input: {
      shopDomain?: unknown;
      webhookSecret?: unknown;
      active?: unknown;
      adminAuth?: unknown;
    },
    fetchImpl: typeof fetch = this.fetchImpl,
  ): Promise<ShopifyConnectionView> {
    if (typeof input.shopDomain !== "string") {
      throw new ShopifySettingsError("shopDomain is required.");
    }
    const shopDomain = normalizeShopDomain(input.shopDomain);
    const secret =
      typeof input.webhookSecret === "string" ? input.webhookSecret.trim() : "";
    if (input.active !== undefined && typeof input.active !== "boolean") {
      throw new ShopifySettingsError("active must be true or false.");
    }
    const active = input.active ?? true;
    const adminInput = validateAdminAuthInput(input);

    // The stored admin-auth state resolves "keep what I have" and tells the
    // verification which credentials to use.
    const stored = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        auth_type: string | null;
        client_id: string | null;
        client_secret: string | null;
        admin_token: string | null;
      }>(
        `select auth_type, client_id, client_secret, admin_token
           from shopify_connections where organization_id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      return row
        ? { ...row, client_secret: openField(row.client_secret), admin_token: openField(row.admin_token) }
        : null;
    });

    let adminFields: AdminAuthFields | null = null;
    let currencyChange: CurrencyChange | null = null;
    if (adminInput) {
      adminFields = await this.verifyAdminAuth(
        shopDomain,
        stored,
        adminInput,
        fetchImpl,
      );
    }

    await withOrg(this.pool, tenantId, async (client) => {
      // Another store: what was read of the old one says nothing about its orders.
      await client.query(
        `update shopify_connections
            set orders_pulled_at = null, products_pulled_at = null, products_full_at = null, orders_history_before = null, orders_history_done = false,
                orders_history_finished_at = null, orders_history_access = null, orders_history_oldest_at = null
          where organization_id = $1 and shop_domain <> $2`,
        [tenantId, shopDomain],
      );
      if (adminFields) {
        // All admin columns are written explicitly, so switching between
        // connection types clears the other type's leftovers. A fresh
        // connection still needs the webhook secret: it is what receives
        // orders, Admin API or not.
        if (stored) {
          await client.query(
            `update shopify_connections
                set shop_domain = $2,
                    webhook_secret = case when $3 = '' then webhook_secret else $3 end,
                    active = $4,
                    auth_type = $5, client_id = $6, client_secret = $7,
                    admin_token = $8, token = $9, token_expires_at = $10,
                    token_scopes = $11, last_test_at = $12, last_test_error = $13,
                    -- Shopify just accepted these credentials: the app is
                    -- installed now. Re-linking after an uninstall clears
                    -- it and asks for one complete product listing, so
                    -- products deleted in Shopify meanwhile are archived.
                    linked_at = now(),
                    products_full_at = case when $4 and uninstalled_at is not null then null else products_full_at end,
                    uninstalled_at = case when $4 then null else uninstalled_at end,
                    updated_at = now()
              where organization_id = $1`,
            [
              tenantId,
              shopDomain,
              sealField(secret),
              active,
              adminFields.authType,
              adminFields.clientId,
              sealField(adminFields.clientSecret),
              sealField(adminFields.adminToken),
              sealField(adminFields.token),
              adminFields.tokenExpiresAt,
              adminFields.tokenScopes,
              adminFields.lastTestAt,
              adminFields.lastTestError,
            ],
          );
        } else {
          // An app link (client ID + secret) needs no webhook secret: SATURN
          // registers the webhook itself and Shopify signs it with the app's
          // client secret. A legacy token still needs one to receive orders.
          if (secret === "" && adminFields.authType !== "dev_dashboard") {
            throw new ShopifySettingsError(
              "The webhook signing secret is required to connect a store.",
            );
          }
          await client.query(
            `insert into shopify_connections
               (organization_id, shop_domain, webhook_secret, active,
                auth_type, client_id, client_secret, admin_token,
                token, token_expires_at, token_scopes, last_test_at, last_test_error, linked_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, now())`,
            [
              tenantId,
              shopDomain,
              sealField(secret),
              active,
              adminFields.authType,
              adminFields.clientId,
              sealField(adminFields.clientSecret),
              sealField(adminFields.adminToken),
              sealField(adminFields.token),
              adminFields.tokenExpiresAt,
              adminFields.tokenScopes,
              adminFields.lastTestAt,
              adminFields.lastTestError,
            ],
          );
        }
        if (adminFields.shopCurrency) {
          await client.query(
            `update shopify_connections set shop_currency = $2, shop_currency_seen_at = now()
              where organization_id = $1`,
            [tenantId, adminFields.shopCurrency],
          );
          // Saving the link is the one moment the business currency follows
          // the store (a person, the platform admin, decided it). It never
          // rewrites existing records.
          if (active) currencyChange = await followStoreCurrency(client, tenantId, adminFields.shopCurrency);
        }
      } else {
        const existing = await client.query(
          `select 1 from shopify_connections where organization_id = $1`,
          [tenantId],
        );
        if (existing.rowCount === 0) {
          if (secret === "") {
            throw new ShopifySettingsError(
              "The webhook signing secret is required to connect a store.",
            );
          }
          await client.query(
            `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active)
             values ($1, $2, $3, $4)`,
            [tenantId, shopDomain, sealField(secret), active],
          );
        } else {
          await client.query(
            `update shopify_connections
                set shop_domain = $2,
                    webhook_secret = case when $3 = '' then webhook_secret else $3 end,
                    active = $4,
                    updated_at = now()
              where organization_id = $1`,
            [tenantId, shopDomain, sealField(secret), active],
          );
        }
      }
    });
    const view = (await this.getConnection(tenantId))!;
    return currencyChange ? { ...view, businessCurrencyChange: currencyChange } : view;
  }

  /** Verifies the requested Admin API credentials with Shopify, live, before save. */
  private async verifyAdminAuth(
    shopDomain: string,
    stored: {
      auth_type: string | null;
      client_id: string | null;
      client_secret: string | null;
      admin_token: string | null;
    } | null,
    adminInput: AdminAuthInput,
    fetchImpl: typeof fetch,
  ): Promise<AdminAuthFields> {
    const now = new Date();
    try {
      if (adminInput.authType === "dev_dashboard") {
        const clientId = adminInput.clientId ?? stored?.client_id ?? null;
        const clientSecret =
          adminInput.clientSecret && adminInput.clientSecret !== ""
            ? adminInput.clientSecret
            : (stored?.client_secret ?? null);
        if (!clientId || !clientSecret) {
          throw new ShopifySettingsError(
            "The client ID and client secret are required to connect a Dev Dashboard app.",
          );
        }
        const granted = await requestClientCredentialsToken(
          { shop: shopDomain, clientId, clientSecret },
          fetchImpl,
        );
        const info = await fetchShopInfo(shopDomain, granted.accessToken, fetchImpl);
        return {
          authType: "dev_dashboard",
          clientId,
          clientSecret,
          adminToken: null,
          token: granted.accessToken,
          tokenExpiresAt: new Date(now.getTime() + granted.expiresIn * 1000),
          tokenScopes: granted.scopes,
          lastTestAt: now,
          lastTestError: null,
          shopCurrency: info.currency,
        };
      }
      const token =
        adminInput.legacyToken && adminInput.legacyToken !== ""
          ? adminInput.legacyToken
          : (stored?.admin_token ?? "");
      if (!token || !LEGACY_TOKEN_PATTERN.test(token)) {
        throw new ShopifySettingsError(
          "A legacy token looks like shpat_ followed by 32 characters.",
        );
      }
      const info = await verifyLegacyToken({ shop: shopDomain, token }, fetchImpl);
      return {
        authType: "legacy_token",
        clientId: null,
        clientSecret: null,
        adminToken: token,
        token: null,
        tokenExpiresAt: null,
        tokenScopes: null,
        lastTestAt: now,
        lastTestError: null,
        shopCurrency: info.currency,
      };
    } catch (error) {
      if (error instanceof ShopifySettingsError) throw error;
      // Nothing is saved: the person is told Shopify refused these credentials.
      throw new ShopifySettingsError(
        error instanceof DomainError
          ? error.message
          : "Shopify could not be reached; try again in a moment.",
      );
    }
  }

  /**
   * Re-checks the saved Admin API connection against Shopify and records the
   * result. Returns the shop name and the scopes the token carries; a
   * failure is recorded in `last_test_error` and raised to the caller.
   */
  async testConnection(
    tenantId: string,
    fetchImpl: typeof fetch = this.fetchImpl,
  ): Promise<{ ok: true; shopName: string; scopes: string | null }> {
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        shop_domain: string;
        auth_type: string | null;
        client_id: string | null;
        client_secret: string | null;
        admin_token: string | null;
      }>(
        `select shop_domain, auth_type, client_id, client_secret, admin_token
           from shopify_connections where organization_id = $1 and active`,
        [tenantId],
      );
      const found = r.rows[0];
      return found
        ? { ...found, client_secret: openField(found.client_secret), admin_token: openField(found.admin_token) }
        : null;
    });
    if (!row || row.auth_type === null) {
      throw new ShopifySettingsError(
        "The Shopify Admin API is not configured for this store.",
      );
    }
    const now = new Date();
    const recordFailure = async (message: string) => {
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `update shopify_connections
              set last_test_at = $2, last_test_error = $3, updated_at = now()
            where organization_id = $1`,
          [tenantId, now, message],
        );
      });
    };
    try {
      let shopName: string;
      let shopCurrency: string | null;
      let scopes: string | null;
      if (row.auth_type === "legacy_token") {
        if (!row.admin_token) {
          throw new ShopifySettingsError(
            "The stored legacy token is missing; reconnect the store.",
          );
        }
        ({ name: shopName, currency: shopCurrency } = await verifyLegacyToken(
          { shop: row.shop_domain, token: row.admin_token },
          fetchImpl,
        ));
        scopes = null;
      } else {
        if (!row.client_id || !row.client_secret) {
          throw new ShopifySettingsError(
            "The stored Dev Dashboard credentials are incomplete; reconnect the store.",
          );
        }
        const granted = await requestClientCredentialsToken(
          {
            shop: row.shop_domain,
            clientId: row.client_id,
            clientSecret: row.client_secret,
          },
          fetchImpl,
        );
        ({ name: shopName, currency: shopCurrency } = await fetchShopInfo(
          row.shop_domain,
          granted.accessToken,
          fetchImpl,
        ));
        scopes = granted.scopes;
        await withOrg(this.pool, tenantId, async (client) => {
          await client.query(
            `update shopify_connections
                set token = $2, token_expires_at = $3, token_scopes = $4,
                    updated_at = now()
              where organization_id = $1`,
            [
              tenantId,
              sealField(granted.accessToken),
              new Date(now.getTime() + granted.expiresIn * 1000),
              granted.scopes,
            ],
          );
        });
      }
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          // The shop's currency is recorded (Health Center compares it); the
          // business currency follows it only when the link is saved.
          `update shopify_connections
              set last_test_at = $2, last_test_error = null, updated_at = now(),
                  shop_currency = coalesce($3, shop_currency),
                  shop_currency_seen_at = case when $3::text is null then shop_currency_seen_at else $2 end
            where organization_id = $1`,
          [tenantId, now, shopCurrency],
        );
      });
      return { ok: true, shopName, scopes };
    } catch (error) {
      const message =
        error instanceof DomainError
          ? error.message
          : "Shopify could not be reached; try again in a moment.";
      await recordFailure(message);
      throw error;
    }
  }

  async deleteConnection(tenantId: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `delete from shopify_connections where organization_id = $1`,
        [tenantId],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }

  /**
   * Handles one webhook call. The signature is checked against the exact
   * body Shopify sent, and the sending store must be the connected one.
   */
  /**
   * Optional instant updates: any signed store-change webhook (product,
   * stock, order, customer…) asks for a sync of this business within
   * seconds. The scheduled sync stays the main path and reads the same
   * data, so a missed or absent webhook loses nothing. Pure ack: nothing
   * from the body is trusted or stored.
   */
  async receiveStoreChange(
    tenantId: string,
    headers: { hmac?: string; shopDomain?: string; topic?: string },
    rawBody: string,
  ): Promise<{ kind: "not-connected" } | { kind: "bad-signature" } | { kind: "ignored"; topic: string } | { kind: "sync"; topic: string }> {
    const check = await this.checkSignature(tenantId, headers, rawBody);
    if (check !== "ok") return { kind: check };
    const topic = headers.topic ?? "";
    return storeChangeTopic(topic) ? { kind: "sync", topic } : { kind: "ignored", topic };
  }

  /** Whether a webhook comes, signed, from the connected store (used before it is stored in the inbox). */
  async verifyWebhook(
    tenantId: string,
    headers: { hmac?: string; shopDomain?: string },
    rawBody: string,
  ): Promise<"ok" | "not-connected" | "bad-signature"> {
    return this.checkSignature(tenantId, headers, rawBody);
  }

  /**
   * Like `verifyWebhook`, but also for a link that is switched off: an
   * `app/uninstalled` delivery may arrive again after the first one turned
   * the link off, and must still be answered (signed by the same app).
   */
  async verifyLifecycleWebhook(
    tenantId: string,
    headers: { hmac?: string; shopDomain?: string },
    rawBody: string,
  ): Promise<"ok" | "not-connected" | "bad-signature"> {
    return this.checkSignature(tenantId, headers, rawBody, true);
  }

  /** Whether the webhook comes, signed, from the connected store. */
  private async checkSignature(
    tenantId: string,
    headers: { hmac?: string; shopDomain?: string },
    rawBody: string,
    includeInactive = false,
  ): Promise<"ok" | "not-connected" | "bad-signature"> {
    const connection = await this.webhookSecrets(tenantId, includeInactive);
    if (!connection) return "not-connected";
    // Webhooks SATURN registered (or the app's own subscriptions) are signed
    // with the app's client secret; ones added by hand in the Shopify admin
    // with the store's webhook secret.
    const signedByApp =
      connection.client_secret !== null &&
      verifyShopifyHmac(connection.client_secret, rawBody, headers.hmac);
    if (
      !(signedByApp || verifyShopifyHmac(connection.webhook_secret, rawBody, headers.hmac)) ||
      headers.shopDomain?.toLowerCase() !== connection.shop_domain
    ) {
      return "bad-signature";
    }
    return "ok";
  }

  private async webhookSecrets(tenantId: string, includeInactive = false) {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        shop_domain: string;
        webhook_secret: string;
        client_secret: string | null;
      }>(
        `select shop_domain, webhook_secret, client_secret from shopify_connections
          where organization_id = $1 and (active or $2)`,
        [tenantId, includeInactive],
      );
      const found = r.rows[0];
      return found
        ? {
            ...found,
            webhook_secret: openField(found.webhook_secret),
            client_secret: openField(found.client_secret),
          }
        : null;
    });
  }

  async receiveWebhook(
    tenantId: string,
    headers: { hmac?: string; shopDomain?: string; topic?: string },
    rawBody: string,
  ): Promise<WebhookOutcome> {
    const check = await this.checkSignature(tenantId, headers, rawBody);
    if (check === "not-connected") return { kind: "not-connected" };
    if (check === "bad-signature") return { kind: "bad-signature" };
    if (headers.topic !== "orders/create") {
      return { kind: "ignored", topic: headers.topic ?? "" };
    }

    let payload: ShopifyOrderPayload;
    try {
      payload = JSON.parse(rawBody) as ShopifyOrderPayload;
    } catch {
      throw new ShopifySettingsError("The webhook body is not valid JSON.");
    }
    if (payload.id === undefined || payload.id === null) {
      throw new ShopifySettingsError("The order has no id.");
    }
    return {
      kind: "processed",
      import: await this.importOrder(tenantId, payload),
    };
  }

  /**
   * Records the order and tries to create it. Shopify may deliver the same
   * order more than once; an already-imported order is returned unchanged.
   * A business problem (unknown SKU, missing phone) is saved as `failed`
   * rather than thrown, so the store isn't asked to resend forever.
   */
  /** Imports one Shopify order (webhook body shape). Idempotent: an order already imported is returned as-is. */
  async importPayload(
    tenantId: string,
    payload: ShopifyOrderPayload,
  ): Promise<ShopifyOrderImport> {
    return this.importOrder(tenantId, payload);
  }

  /**
   * Keeps an order Shopify gave only in part on the list of failed imports.
   * Its items are left out, so nothing can ever be made from the part, and
   * without its change time any later copy counts as newer. An order already
   * imported is not touched.
   */
  async recordIncomplete(tenantId: string, order: ShopifyOrderPayload, why: string, retry = false): Promise<void> {
    const { updated_at: _at, ...rest } = order;
    // Kept under another name: nothing read is thrown away, and nobody imports a part as the whole.
    const seen = order.line_items?.length ? { line_items_seen: order.line_items } : {};
    await withOrg(this.pool, tenantId, (client) =>
      client.query(
        `insert into shopify_order_imports
           (organization_id, shopify_order_id, shopify_order_name, status, error_code, error_detail, payload, seen_in_shop)
         values ($1, $2, $3, 'failed', $4, $5, $6, (select shop_domain from shopify_connections where organization_id = $1))
         on conflict (organization_id, shopify_order_id) do update
           set error_code = excluded.error_code, error_detail = excluded.error_detail, payload = case when excluded.payload ? 'line_items_seen' or not shopify_order_imports.payload ? 'line_items_seen' then excluded.payload
                              else excluded.payload || jsonb_build_object('line_items_seen', shopify_order_imports.payload -> 'line_items_seen') end,
               attempts = shopify_order_imports.attempts + $7, updated_at = now()
         where shopify_order_imports.status <> 'imported'`,
        [
          tenantId, String(order.id), order.name ?? null, ORDER_INCOMPLETE, why.slice(0, 500),
          JSON.stringify({ ...rest, ...seen, line_items: [] }), retry ? 1 : 0,
        ],
      ),
    );
  }

  private async importOrder(
    tenantId: string,
    incoming: ShopifyOrderPayload,
    retry = false,
  ): Promise<ShopifyOrderImport> {
    const shopifyOrderId = String(incoming.id);
    const existing = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ImportRow & { payload: ShopifyOrderPayload }>(
        `insert into shopify_order_imports
           (organization_id, shopify_order_id, shopify_order_name, status, payload, seen_in_shop)
         values ($1, $2, $3, 'failed', $4, (select shop_domain from shopify_connections where organization_id = $1))
         on conflict (organization_id, shopify_order_id) do update
           set updated_at = shopify_order_imports.updated_at
         returning ${IMPORT_COLUMNS}, payload`,
        [
          tenantId,
          shopifyOrderId,
          incoming.name ?? null,
          JSON.stringify(incoming),
        ],
      );
      return r.rows[0]!;
    });
    if (existing.status === "imported") return toImport(existing);
    // Corrected in Shopify since the first try (a phone number added, say):
    // that copy is the one to import, and to keep for the next try.
    const payload = fresherPayload(existing.payload, incoming);
    let linked = false;
    /** The product each item was filed under. */
    let filed: Array<string | null> | null = null;
    const key = `shopify-${shopifyOrderId}`;

    let outcome: {
      status: "imported" | "failed";
      orderId: string | null;
      code: string | null;
      detail: string | null;
    };
    try {
      const matched = await this.matched(tenantId, payload);
      filed = (matched.line_items ?? []).map((i) => i.sku ?? null);
      const request = mapShopifyOrder(matched);
      const placeholders = await this.ensureVariants(tenantId, matched);
      const created = await this.orders.createOrder(
        tenantId,
        key,
        request,
        // Sold in Shopify: its prices and currency are kept as they were.
        { pricing: "source" },
      );
      if (placeholders.length > 0 && created.created) {
        // Staff see on the order which items need linking to a current product.
        await this.orders
          .addNote(
            tenantId,
            created.result.order.id,
            `Needs product link: ${placeholders.map((p) => `${p.title} (${p.sku})`).join(", ")} ` +
              `not in SATURN's catalog. Choose the right product on the item, then check the order again.`,
            false,
            null,
          )
          .catch(() => undefined);
      }
      outcome = {
        status: "imported",
        orderId: created.result.order.id,
        code: null,
        detail: null,
      };
    } catch (error) {
      const refused = refusedValue(error);
      if (!(error instanceof DomainError) && !refused) throw error;
      // The order was created by an earlier try that stopped before saying so,
      // and was changed in Shopify since: link it. The copy first kept stays,
      // so the next sync sees what changed.
      const made = error instanceof IdempotencyConflictError ? await this.orderIdByKey(tenantId, key) : null;
      linked = made !== null;
      outcome = made
        ? { status: "imported", orderId: made, code: null, detail: null }
        : refused ?? { status: "failed", orderId: null, code: (error as DomainError).code, detail: (error as DomainError).message };
    }

    const saved = await withOrg(this.pool, tenantId, async (client) => {
      // An order that entered keeps the copy it was made from, so the next sync
      // sees what changed since. A failed one keeps the freshest: another try
      // may have stored a newer copy while this one ran.
      const now = await client.query<{ payload: ShopifyOrderPayload }>(
        "select payload from shopify_order_imports where organization_id = $1 and id = $2 for update",
        [tenantId, existing.id],
      );
      const kept = linked ? existing.payload
        : outcome.status === "imported" ? payload
        : fresherPayload(now.rows[0]?.payload ?? payload, payload);
      const r = await client.query<ImportRow>(
        `update shopify_order_imports
            set status = $3, order_id = $4, error_code = $5, error_detail = $6,
                attempts = attempts + $7, payload = $8, updated_at = now()
          where organization_id = $1 and id = $2 and status <> 'imported'
          returning ${IMPORT_COLUMNS}`,
        [
          tenantId,
          existing.id,
          outcome.status,
          outcome.orderId,
          outcome.code,
          outcome.detail,
          retry ? 1 : 0,
          JSON.stringify(kept),
        ],
      );
      if (r.rows[0]) return toImport(r.rows[0]);
      // Another try imported it meanwhile: that result stands.
      const done = await client.query<ImportRow>(
        `select ${IMPORT_COLUMNS} from shopify_order_imports where organization_id = $1 and id = $2`,
        [tenantId, existing.id],
      );
      return toImport(done.rows[0]!);
    });
    // A person matched one of its items while it entered: the order takes that product too.
    if (saved.status === "imported" && saved.orderId && filed) {
      const now = await this.matcher(tenantId, payload.line_items ?? []);
      if ((payload.line_items ?? []).some((i, n) => now(i) !== filed![n])) await this.refreshImported(tenantId, saved.orderId, payload);
    }
    return saved;
  }

  /**
   * Brings an order SATURN already imported in line with Shopify's current
   * copy, since staff often edit orders in Shopify after they arrive (a
   * size swapped on the confirmation call, an item removed, the address
   * corrected). Shopify is the source of truth:
   *
   * - the delivery address always takes Shopify's;
   * - the items are replaced while the order is pending or on hold, and stock
   *   it held for the old ones is freed (a person's edit still on its way there is kept, unless it was
   *   made on a list that was cut, see `lines_partial`); later, items are never changed under the warehouse's feet:
   *   the order gets a note with Shopify's items instead (once per change).
   *
   * Nothing here is sent back to Shopify.
   */
  async refreshImported(tenantId: string, orderId: string, sent: ShopifyOrderPayload, tries = 3): Promise<OrderRefresh> {
    const copies = await withOrg(this.pool, tenantId, async (client) => (await client.query<{ items: unknown }>(
      `select jsonb_path_query_array(payload, '$.line_items[*]') || jsonb_path_query_array(payload, '$.line_items_noted[*]') as items
         from shopify_order_imports where organization_id = $1 and order_id = $2 limit 1`, [tenantId, orderId])).rows[0]?.items);
    const all = [...(sent.line_items ?? []), ...(Array.isArray(copies) ? (copies as NonNullable<ShopifyOrderPayload["line_items"]>) : [])];
    // An answer without product ids doesn't make SATURN forget the ones it knows.
    const original = sent.line_items ? { ...sent, line_items: sent.line_items.map(withProductIds(all)) } : sent;
    const match = await this.matcher(tenantId, all);
    const payload = withSaturnSkus(original, match);
    const read = (items: unknown[]) => mapShopifyOrderLines(payload, withSaturnSkus({ id: 0, line_items: items as NonNullable<ShopifyOrderPayload["line_items"]> }, match).line_items!);
    const outcome: OrderRefresh = { address: false, lines: "same" };
    let request: ReturnType<typeof mapShopifyOrder>;
    try {
      request = mapShopifyOrder(payload);
    } catch {
      return outcome; // Shopify's copy can't be read as an order (say, no phone): keep SATURN's.
    }
    await this.ensureVariants(tenantId, payload);
    const shopifyLines: LineFact[] = request.lines.map((l) => ({
      sku: l.sku,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
    }));
    const note = await withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ status: string; address_id: string | null; held: boolean; seen: unknown; noted: unknown; copy: ShopifyOrderPayload | null; partial: boolean | null }>(
        `select o.status, o.address_id,
                (select i.payload from shopify_order_imports i where i.organization_id = o.organization_id and i.order_id = o.id limit 1) as copy,
                exists (select 1 from stock_reservations r
                         where r.organization_id = o.organization_id and r.order_id = o.id
                           and r.status = 'active') as held,
                (select i.payload -> 'line_items' from shopify_order_imports i
                  where i.organization_id = o.organization_id and i.order_id = o.id
                  limit 1) as seen,
                (select i.payload -> 'line_items_noted' from shopify_order_imports i
                  where i.organization_id = o.organization_id and i.order_id = o.id
                  limit 1) as noted,
                (select bool_or(i.lines_partial) from shopify_order_imports i
                  where i.organization_id = o.organization_id and i.order_id = o.id) as partial
           from orders o
          where o.organization_id = $1 and o.id = $2
          for update of o`,
        [tenantId, orderId],
      );
      const row = order.rows[0];
      if (!row) return null;
      // A person matched an item while this was prepared: begin again with it.
      const fresh = await productMatcher(client, tenantId, all);
      if (tries > 1 && all.some((i) => fresh(i) !== match(i))) return "again" as const;
      // A person's edit still on its way to Shopify is kept, not overwritten.
      const waiting = await client.query<{ kind: string }>(
        `select kind from shopify_pending_writes
          where organization_id = $1 and entity_id = $2 and done_at is null
            and kind in ('order_address', 'order_lines')`,
        [tenantId, orderId],
      );
      const waits = new Set(waiting.rows.map((w) => w.kind));

      if (row.address_id && !waits.has("order_address")) {
        const a = request.address;
        const was = (await client.query<{ line1: string; line2: string | null; city: string | null; governorate: string | null }>(
          "select line1, line2, city, coalesce(governorate_code, raw_governorate) as governorate from addresses where organization_id = $1 and id = $2", [tenantId, row.address_id])).rows[0];
        const changed = await client.query(
          `update addresses
              set line1 = $3, line2 = $4, city = $5, governorate_code = $6, raw_governorate = $7
            where organization_id = $1 and id = $2
              and (line1, coalesce(line2, ''), coalesce(city, ''), coalesce(raw_governorate, ''))
                  is distinct from ($3, coalesce($4, ''), coalesce($5, ''), coalesce($7, ''))`,
          [tenantId, row.address_id, a.line1, a.line2 ?? null, a.city ?? null, resolveGovernorate(a.governorate), a.governorate],
        );
        // The same place written another way ("Cairo", "القاهرة") is no news.
        outcome.address = (changed.rowCount ?? 0) > 0 && (!was || addressHash(was) !== addressHash(a));
        // The label was made for the old one: only a person can tell the courier.
        if (outcome.address && ON_THE_WAY.has(row.status)) await differs(client, tenantId, orderId, "SHOPIFY_ADDRESS_CHANGED");
      }

      const current = await client.query<{ sku: string; quantity: number; unit_price_minor: number }>(
        // Compared as the product is called now, as Shopify's items are above.
        `select v.sku, l.quantity, l.unit_price_minor from order_lines l join variants v on v.id = l.variant_id where l.organization_id = $1 and l.order_id = $2`,
        [tenantId, orderId],
      );
      const saturnLines = current.rows.map((l) => ({ sku: l.sku, quantity: l.quantity, unitPriceMinor: l.unit_price_minor }));
      // What Shopify said last time, so a note is written once per change.
      const before = Array.isArray(row.seen) ? read(row.seen) : null;
      const last = (Array.isArray(row.noted) ? row.noted : Array.isArray(row.seen) ? row.seen : []) as NonNullable<ShopifyOrderPayload["line_items"]>;
      // A copy from before SATURN read sizes is replaced by one that tells them apart. Nothing changed in the store by that.
      const vague = last.some((i) => !sizeKnown(i)) && (original.line_items ?? []).every(sizeKnown);
      const plain = (items: NonNullable<ShopifyOrderPayload["line_items"]>) => items.map((i) => ({ sku: lineSku(i), quantity: i.quantity, unitPriceMinor: decimalToMinor(i.price) }));
      const said = vague && sameLines(plain(last), plain(original.line_items ?? [])) ? shopifyLines : Array.isArray(row.noted) ? read(row.noted) : before;
      const keep = (copy: object) => client.query(
        `update shopify_order_imports set payload = $3, updated_at = now()
          where organization_id = $1 and order_id = $2`,
        [tenantId, orderId, JSON.stringify(copy)],
      );
      const phoneWas = phoneOf(row.copy);
      const phoneIs = phoneOf(original);
      // The number SATURN has already (corrected here first, say) is no news either.
      const ours = phoneIs !== null && (await client.query("select 1 from orders o join customers c on c.id = o.customer_id where o.organization_id = $1 and o.id = $2 and c.phone = $3", [tenantId, orderId, phoneIs])).rowCount === 1;
      const phoneChanged = phoneWas !== null && phoneIs !== null && phoneWas !== phoneIs;
      if (phoneChanged && !ours && LIVE.has(row.status)) await differs(client, tenantId, orderId, "SHOPIFY_PHONE_CHANGED");
      if (phoneChanged || vague || !said || !sameLines(said, shopifyLines)) {
        // Where SATURN's items may be cut, `line_items` stays the list they came
        // from: a longer one there would pass them off as whole below.
        await keep(row.partial ? { ...original, line_items: row.seen ?? [], line_items_noted: original.line_items } : original);
      }
      /** SATURN's items are Shopify's whole list now. */
      const whole = async () => {
        if (!row.partial) return;
        await keep(original);
        await client.query(
          `update shopify_order_imports set lines_partial = false where organization_id = $1 and order_id = $2`,
          [tenantId, orderId],
        );
      };
      if (sameLines(saturnLines, shopifyLines)) {
        await client.query(
          `update exceptions set status = 'resolved', resolution = 'auto: the same as in Shopify again', resolved_at = now()
            where organization_id = $1 and order_id = $2 and reason_code = 'SHOPIFY_ITEMS_DIFFER' and status = 'open'`, [tenantId, orderId]);
        await whole();
        return null;
      }
      if (waits.has("order_lines")) {
        // Marked to be sure, but what was read then is the whole list: the person's edit stays.
        if (row.partial && before && sameLines(before, shopifyLines)) await whole();
        if (!row.partial || (before && sameLines(before, shopifyLines))) return null;
      }

      if (LINES_EDITABLE.has(row.status)) {
        const variants = await client.query<{ id: string; sku: string }>(
          `select id, sku from variants where organization_id = $1 and sku = any($2::text[])`,
          [tenantId, request.lines.map((l) => l.sku)],
        );
        const bySku = new Map(variants.rows.map((v) => [v.sku, v.id]));
        if (request.lines.some((l) => !bySku.has(l.sku))) return null;
        // Put on hold after its check: what it held was for the old items.
        if (row.held) await client.query("select app_release_order_reservations($1, $2, null, null)", [tenantId, orderId]);
        await client.query(`delete from order_lines where organization_id = $1 and order_id = $2`, [tenantId, orderId]);
        for (const line of request.lines) {
          await client.query(
            `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [tenantId, orderId, bySku.get(line.sku), line.sku, line.quantity, line.unitPriceMinor, line.currency],
          );
        }
        await whole();
        outcome.lines = "replaced";
        return `Items updated from Shopify: ${describeLines(shopifyLines)} (was ${describeLines(saturnLines)}).`;
      }
      if (said && sameLines(said, shopifyLines)) return null; // already noted
      outcome.lines = "noted";
      if (LIVE.has(row.status)) await differs(client, tenantId, orderId, "SHOPIFY_ITEMS_DIFFER");
      return `Shopify now has these items: ${describeLines(shopifyLines)}. ` +
        `SATURN kept ${describeLines(saturnLines)} because the order is already ${row.status.replace(/_/g, " ")}; ` +
        `check it before packing.`;
    });
    if (note === "again") return this.refreshImported(tenantId, orderId, sent, tries - 1);
    for (const text of [note, outcome.address ? "The delivery address was changed in Shopify and taken over." : null]) {
      if (text) await this.orders.addNote(tenantId, orderId, text, false, null).catch(() => undefined);
    }
    return outcome;
  }

  /**
   * An order may name SKUs SATURN does not have: products deleted or re-coded
   * in Shopify since. Rather than refuse the order (losing its revenue and
   * customer), each unknown SKU gets an archived placeholder product named
   * after the order line, tagged "shopify-order-only" so staff can find and
   * merge them. Archived products are never pushed to Shopify.
   */
  private async ensureVariants(
    tenantId: string,
    payload: ShopifyOrderPayload,
  ): Promise<Array<{ sku: string; title: string }>> {
    const items = orderLineItems(payload);
    if (items.length === 0) return [];
    return withOrg(this.pool, tenantId, async (client) => {
      const known = await client.query<{ sku: string }>(
        `select sku from variants where organization_id = $1 and sku = any($2::text[])`,
        [tenantId, items.map((i) => i.sku)],
      );
      const have = new Set(known.rows.map((r) => r.sku));
      // Items filed under a placeholder: new ones, and ones made by an earlier order.
      const placeholderRows = await client.query<{ sku: string }>(
        `select v.sku from variants v join products p on p.id = v.product_id
          where v.organization_id = $1 and v.sku = any($2::text[]) and p.tags ? 'shopify-order-only'`,
        [tenantId, items.map((i) => i.sku)],
      );
      const placeholders = new Set(placeholderRows.rows.map((r) => r.sku));
      for (const item of items) {
        if (have.has(item.sku)) continue;
        placeholders.add(item.sku);
        const product = await client.query<{ id: string }>(
          `insert into products (organization_id, name_ar, name_en, description_en, status, tags)
           values ($1, $2, $2, $3, 'archived', '["shopify-order-only"]'::jsonb)
           returning id`,
          [
            tenantId,
            item.title,
            "Added from a Shopify order: this SKU is no longer in the Shopify catalog.",
          ],
        );
        const variant = await client.query(
          `insert into variants (organization_id, product_id, sku, price_minor, currency)
           values ($1, $2, $3, $4, $5)
           on conflict (organization_id, sku) do nothing
           returning id`,
          [tenantId, product.rows[0]!.id, item.sku, item.priceMinor, item.currency],
        );
        if (variant.rowCount === 0) {
          await client.query(`delete from products where id = $1`, [product.rows[0]!.id]);
        }
      }
      return items.filter((i) => placeholders.has(i.sku)).map(({ sku, title }) => ({ sku, title }));
    });
  }

  private matcher(tenantId: string, items: NonNullable<ShopifyOrderPayload["line_items"]>) {
    return withOrg(this.pool, tenantId, (client) => productMatcher(client, tenantId, items));
  }

  private async matched(tenantId: string, payload: ShopifyOrderPayload): Promise<ShopifyOrderPayload> {
    return withSaturnSkus(payload, await this.matcher(tenantId, payload.line_items ?? []));
  }

  private async orderIdByKey(tenantId: string, key: string): Promise<string | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ id: string }>(
        `select id from orders where organization_id = $1 and idempotency_key = $2`,
        [tenantId, key],
      );
      return r.rows[0]?.id ?? null;
    });
  }

  /**
   * Shopify orders that did not become SATURN orders, oldest first, with their
   * exact number. One being imported this minute is not counted as held.
   */
  async listHeld(
    tenantId: string,
    limit = 200,
  ): Promise<{ imports: ShopifyOrderImport[]; total: number }> {
    return withOrg(this.pool, tenantId, async (client) => {
      const held = `from shopify_order_imports
        where organization_id = $1 and status = 'failed'
          and (error_code is not null or updated_at < now() - interval '5 minutes')`;
      const total = await client.query<{ n: number }>(`select count(*)::int as n ${held}`, [tenantId]);
      const r = await client.query<ImportRow>(
        `select ${IMPORT_COLUMNS} ${held} order by received_at, id limit $2`,
        [tenantId, limit],
      );
      return { imports: r.rows.map(toImport), total: total.rows[0]!.n };
    });
  }

  async listImports(
    tenantId: string,
    filter: { status?: string } = {},
  ): Promise<ShopifyOrderImport[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const params: unknown[] = [tenantId];
      let where = "organization_id = $1";
      if (filter.status === "imported" || filter.status === "failed") {
        params.push(filter.status);
        where += ` and status = $2`;
      }
      const r = await client.query<ImportRow>(
        `select ${IMPORT_COLUMNS} from shopify_order_imports
          where ${where} order by received_at desc limit 200`,
        params,
      );
      return r.rows.map(toImport);
    });
  }

  /**
   * Tries a failed import again, e.g. after the missing SKU was added. One
   * that Shopify gave only in part is read again from Shopify first.
   */
  async retryImport(tenantId: string, id: string, fresh = false): Promise<ShopifyOrderImport> {
    const find = () => withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ImportRow & { payload: ShopifyOrderPayload }>(
        `select ${IMPORT_COLUMNS}, payload from shopify_order_imports where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      return r.rows[0] ?? null;
    });
    const row = await find();
    if (!row) throw new ShopifyImportNotFoundError();
    // Kept without its items (a part is never tried as the whole): read again, whatever the last error was.
    const cut = !row.payload.line_items?.length && "line_items_seen" in row.payload;
    if (row.status === "imported") return toImport(row);
    if (row.error_code !== ORDER_INCOMPLETE && !cut) {
      // A person usually corrected the order in the store first: try that copy. Not to be had, the kept one is tried.
      const now = fresh && this.readWhole ? await this.readWhole(tenantId, row.shopify_order_id).catch(() => null) : null;
      return this.importOrder(tenantId, now ?? row.payload, true);
    }
    let whole: ShopifyOrderPayload;
    try {
      if (!this.readWhole) throw new IncompleteReadError("This order must be read again from Shopify; the next sync does it.");
      whole = await this.readWhole(tenantId, row.shopify_order_id);
    } catch (error) {
      // No access to the store at all is not this order's fault: said, not counted.
      if (error instanceof DomainError) throw error;
      await this.recordIncomplete(tenantId, row.payload, error instanceof Error ? error.message : "Shopify did not answer.", true);
      return toImport((await find())!);
    }
    return this.importOrder(tenantId, whole, true);
  }
}

/** Nothing has reached the customer yet: a difference with the store still matters. */
const LIVE: ReadonlySet<string> = new Set(["pending", "validated", "on_hold", "confirmed", "allocated", "label_created", "shipped", "out_for_delivery"]);
/** A label was made, with the address as it was. */
const ON_THE_WAY: ReadonlySet<string> = new Set(["label_created", "shipped", "out_for_delivery"]);

/** The number the order would be delivered with, or null when the copy can't be read. */
function phoneOf(payload: ShopifyOrderPayload | null): string | null {
  try {
    return payload ? normalizePhone(mapShopifyOrder(payload).customer.phone) : null;
  } catch {
    return null;
  }
}

/** One open problem per kind, for whoever compares the two. */
async function differs(client: PoolClient, tenantId: string, orderId: string, reason: ShopifyDifference): Promise<void> {
  await client.query(
    `insert into exceptions (organization_id, order_id, reason_code, status, due_at)
     select $1, $2, $3, 'open', $4
      where not exists (select 1 from exceptions where organization_id = $1 and order_id = $2 and reason_code = $3 and status = 'open')`,
    [tenantId, orderId, reason, defaultDueAt(new Date())]);
}

/** "2 × 8031-82-2, 1 × TEE-M" */
function describeLines(lines: readonly LineFact[]): string {
  return lines.length === 0 ? "no items" : lines.map((l) => `${l.quantity} × ${l.sku}`).join(", ");
}

/** The lines of a stored payload's `line_items`, read the same way as a new one. */
function mapShopifyOrderLines(payload: ShopifyOrderPayload, lineItems: unknown[]): LineFact[] | null {
  try {
    return mapShopifyOrder({ ...payload, line_items: lineItems as NonNullable<ShopifyOrderPayload["line_items"]> }).lines.map((l) => ({
      sku: l.sku,
      quantity: l.quantity,
      unitPriceMinor: l.unitPriceMinor,
    }));
  } catch {
    return null;
  }
}

/** Shopify topics whose change SATURN's sync reads (products, stock, orders, customers). */
const STORE_CHANGE_TOPICS = /^(products|inventory_levels|inventory_items|orders|customers|refunds|fulfillments|fulfillment_events|order_transactions)\//;

/** True for a webhook topic that should trigger a sync. Pure, for tests. */
export function storeChangeTopic(topic: string): boolean {
  return STORE_CHANGE_TOPICS.test(topic);
}
