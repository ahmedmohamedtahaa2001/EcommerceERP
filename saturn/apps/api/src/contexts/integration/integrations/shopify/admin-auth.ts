import { DomainError, normalizeCurrency } from "@saturn/shared";

/**
 * Shopify answered, and the answer means these Admin API credentials or
 * tokens cannot be used. 4xx on purpose: the person is told, not the log.
 */
export class ShopifyAdminAuthError extends DomainError {
  readonly statusCode = 422;
  constructor(message: string) {
    super("shopify-admin-auth", message);
  }
}

/**
 * A pasted Admin API access token: `shpat_` (custom app) or `shpua_` (user
 * token, accepted for testing) followed by 32 hex characters.
 * Checked locally before anything is sent anywhere.
 */
export const LEGACY_TOKEN_PATTERN = /^shp(?:at|ua)_[0-9a-f]{32}$/;

/**
 * The GraphQL Admin API version SATURN calls. The `shop { name }` probe
 * below works on any current version; pin one so the URL is stable.
 */
const ADMIN_API_VERSION = "2026-01";

function tokenUrl(shop: string): string {
  return `https://${shop}/admin/oauth/access_token`;
}

function adminUrl(shop: string): string {
  return `https://${shop}/admin/api/${ADMIN_API_VERSION}/graphql.json`;
}

async function callShopify(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ShopifyAdminAuthError(
      "Shopify could not be reached; try again in a moment.",
    );
  }
}

/**
 * Shopify's client credentials grant (Dev Dashboard apps acting on stores in
 * their own organization). Form-encoded, no `scope` parameter — Shopify
 * ignores it; the token always carries what the store granted the install.
 */
export async function requestClientCredentialsToken(
  input: { shop: string; clientId: string; clientSecret: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ accessToken: string; scopes: string; expiresIn: number }> {
  const response = await callShopify(
    tokenUrl(input.shop),
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: input.clientId,
        client_secret: input.clientSecret,
      }).toString(),
    },
    fetchImpl,
  );
  const payload = (await response.json().catch(() => null)) as {
    access_token?: string;
    scope?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  } | null;
  if (!response.ok || !payload?.access_token) {
    throw new ShopifyAdminAuthError(
      `Shopify refused these credentials (${response.status}${payload?.error_description ? `: ${payload.error_description}` : ""}).`,
    );
  }
  return {
    accessToken: payload.access_token,
    scopes: payload.scope ?? "",
    expiresIn: payload.expires_in ?? 86399,
  };
}

/** What the link check reads from the shop. `currency` is the shop's own currency (Shopify `shop.currencyCode`). */
export interface ShopInfo {
  name: string;
  currency: string | null;
}

/** `shop { name currencyCode }` against the GraphQL Admin API with an access token. */
export async function fetchShopInfo(
  shop: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ShopInfo> {
  const response = await callShopify(
    adminUrl(shop),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Shopify-Access-Token": accessToken,
      },
      body: JSON.stringify({ query: "query saturnShopInfo { shop { name currencyCode } }" }),
    },
    fetchImpl,
  );
  if (response.status === 401 || response.status === 403) {
    throw new ShopifyAdminAuthError(
      "Shopify rejected this access token; it may have expired or been revoked.",
    );
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: { shop?: { name?: string; currencyCode?: string } };
  } | null;
  const name = payload?.data?.shop?.name;
  if (!response.ok || !name) {
    throw new ShopifyAdminAuthError(
      `Shopify did not answer the connection check (${response.status}).`,
    );
  }
  return { name, currency: normalizeCurrency(payload?.data?.shop?.currencyCode) };
}

/** The shop's name only (kept for callers that need nothing else). */
export async function fetchShopName(
  shop: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  return (await fetchShopInfo(shop, accessToken, fetchImpl)).name;
}

/** Verifies a pasted legacy custom-app token by using it to read the shop's name and currency. */
export async function verifyLegacyToken(
  input: { shop: string; token: string },
  fetchImpl: typeof fetch = fetch,
): Promise<ShopInfo> {
  return fetchShopInfo(input.shop, input.token, fetchImpl);
}
