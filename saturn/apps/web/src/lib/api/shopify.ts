import { apiFetch } from "./client";

export interface ShopifyConnection {
  shopDomain: string;
  active: boolean;
  hasWebhookSecret: boolean;
  /** `dev_dashboard` | `legacy_token` | null (null = Admin API not configured). */
  authType: "dev_dashboard" | "legacy_token" | null;
  hasClientCredentials: boolean;
  hasAdminToken: boolean;
  /** The scopes Shopify reported the token carries. */
  scopes: string | null;
  lastTestAt: string | null;
  lastTestError: string | null;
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

/** `GET /v1/integrations/shopify`: the linked store (never its secret) and the webhook path. */
export function getShopifyConnection(): Promise<{
  connection: ShopifyConnection | null;
  webhookPath: string;
}> {
  return apiFetch("/v1/integrations/shopify");
}

/** `PUT /v1/integrations/shopify`. Leave `webhookSecret` empty to keep the saved one. */
export function saveShopifyConnection(body: {
  shopDomain: string;
  webhookSecret?: string;
  active?: boolean;
  adminAuth?:
    | { authType: "dev_dashboard"; clientId: string; clientSecret?: string }
    | { authType: "legacy_token"; legacyToken: string };
}): Promise<{ connection: ShopifyConnection }> {
  return apiFetch("/v1/integrations/shopify", { method: "PUT", body });
}

/**
 * `POST /v1/integrations/shopify/test-connection`: re-checks the saved Admin
 * API link with Shopify and records the result.
 */
export function testShopifyConnection(): Promise<{
  ok: true;
  shopName: string;
  scopes: string | null;
}> {
  return apiFetch("/v1/integrations/shopify/test-connection", {
    method: "POST",
  });
}

export function disconnectShopify(): Promise<void> {
  return apiFetch<void>("/v1/integrations/shopify", { method: "DELETE" });
}

export function listShopifyImports(
  status?: "failed" | "imported",
): Promise<{ imports: ShopifyOrderImport[] }> {
  return apiFetch("/v1/integrations/shopify/imports", {
    searchParams: status ? { status } : {},
  });
}

export function retryShopifyImport(id: string): Promise<ShopifyOrderImport> {
  return apiFetch(
    `/v1/integrations/shopify/imports/${encodeURIComponent(id)}/retry`,
    { method: "POST" },
  );
}

export interface ShopifyProductSyncRun {
  runId: string;
  kind: "full" | "push";
  status: "success" | "failed";
  fetched: number;
  createdProducts: number;
  updatedProducts: number;
  createdVariants: number;
  updatedVariants: number;
  pushed: number;
  archived: number;
  problems: Array<{ code: string; detail?: string; sku?: string }>;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

/** Runs a full two-way product sync with the connected store. */
export function syncShopifyProducts(): Promise<ShopifyProductSyncRun> {
  return apiFetch("/v1/integrations/shopify/product-sync", { method: "POST" });
}

/** Result of `POST /v1/integrations/shopify/orders/backfill`. */
export interface ShopifyOrderBackfillReport {
  status: "success" | "failed";
  fetched: number;
  imported: number;
  failed: number;
  error: string | null;
  finishedAt: string;
}

/** Imports the store's existing orders (safe to rerun: no duplicates). */
export function importShopifyOrders(): Promise<ShopifyOrderBackfillReport> {
  return apiFetch("/v1/integrations/shopify/orders/backfill", { method: "POST" });
}

/** Result of `POST /v1/integrations/shopify/stock/sync`. */
export interface ShopifyStockSyncReport {
  status: "success" | "failed";
  locations: number;
  locationsCreated: number;
  adjusted: number;
  unchanged: number;
  unlinked: number;
  failed: number;
  error: string | null;
  finishedAt: string;
}

/** Mirrors Shopify locations and available stock into SATURN. */
export function syncShopifyStock(): Promise<ShopifyStockSyncReport> {
  return apiFetch("/v1/integrations/shopify/stock/sync", { method: "POST" });
}

export function listShopifyProductSyncs(): Promise<{
  runs: ShopifyProductSyncRun[];
}> {
  return apiFetch("/v1/integrations/shopify/product-syncs");
}
