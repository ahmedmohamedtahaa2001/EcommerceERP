import { apiFetch } from "./client";

export interface ShopifyConnection {
  shopDomain: string;
  active: boolean;
  hasWebhookSecret: boolean;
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
}): Promise<{ connection: ShopifyConnection }> {
  return apiFetch("/v1/integrations/shopify", { method: "PUT", body });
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
