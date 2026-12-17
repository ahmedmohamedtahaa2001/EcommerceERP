import { apiFetch } from "./client";

export type HealthLevel = "off" | "ok" | "delayed" | "attention";

export interface ProviderHealth {
  provider: "shopify" | "bosta";
  level: HealthLevel;
  reasons: string[];
  connected: boolean;
  lastError: string | null;
  lastSuccessAt: string | null;
  pendingEdits: number;
  failedEdits: number;
  oldestPendingEditAt: string | null;
  waitingWebhooks: number;
  deadWebhooks: number;
  oldestWaitingWebhookAt: string | null;
  failedImports: number;
  lastWebhookAt: string | null;
}

export interface IntegrationHealth {
  checkedAt: string;
  providers: ProviderHealth[];
  lastRun: { status: string; startedAt: string; finishedAt: string | null; failedSteps: string[] } | null;
  deadLetters: number;
}

export function getIntegrationHealth(signal?: AbortSignal): Promise<IntegrationHealth> {
  return apiFetch("/v1/integrations/health", signal ? { signal } : {});
}

export interface PendingWrite {
  id: string;
  kind: string;
  status: "pending" | "succeeded" | "skipped" | "failed";
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

export function listFailedEdits(signal?: AbortSignal): Promise<{ items: PendingWrite[] }> {
  return apiFetch("/v1/integrations/shopify/pending-writes", {
    searchParams: { status: "failed", limit: "50" },
    ...(signal ? { signal } : {}),
  });
}

export function retryFailedEdit(id: string): Promise<{ ok: true }> {
  return apiFetch(`/v1/integrations/shopify/pending-writes/${encodeURIComponent(id)}/retry`, { method: "POST" });
}

export interface InboxDelivery {
  id: string;
  provider: "shopify" | "bosta";
  topic: string;
  externalResourceId: string | null;
  status: "received" | "processing" | "processed" | "failed" | "dead";
  attempts: number;
  receivedAt: string;
  lastError: string | null;
}

export function listStuckWebhooks(signal?: AbortSignal): Promise<{ items: InboxDelivery[] }> {
  return apiFetch("/v1/integrations/webhook-inbox", {
    searchParams: { status: "dead", limit: "50" },
    ...(signal ? { signal } : {}),
  });
}

export function retryWebhook(id: string): Promise<{ ok: true }> {
  return apiFetch(`/v1/integrations/webhook-inbox/${encodeURIComponent(id)}/retry`, { method: "POST" });
}
