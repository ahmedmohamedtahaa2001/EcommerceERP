import type {
  HealthItemsResponse,
  HealthMetricsResponse,
  HealthOverviewResponse,
  HealthRun,
  HealthRunsResponse,
} from "@saturn/contracts/integration-health";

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
  stock: { sku: string | null; delta: number; location: string | null } | null;
  /** Shopify may have it already. */
  maybeSent: boolean;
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

/** Every record that is not in step, without edits and webhooks: those have lists of their own. */
export function listHealthItems(provider: "shopify" | "bosta" | undefined, signal?: AbortSignal): Promise<HealthItemsResponse> {
  return apiFetch("/v1/integrations/health/items", { searchParams: { provider, limit: 200, view: "records" }, ...(signal ? { signal } : {}) });
}

export function retryOrderImport(id: string): Promise<{ status: string }> {
  return apiFetch(`/v1/integrations/shopify/imports/${encodeURIComponent(id)}/retry`, { method: "POST", body: {} });
}

/** A person found it in Shopify: closed, never sent again. */
export function closeArrivedEdit(id: string): Promise<{ ok: true }> {
  return apiFetch(`/v1/integrations/shopify/pending-writes/${encodeURIComponent(id)}/arrived`, { method: "POST" });
}

export interface InboxDelivery {
  id: string;
  provider: "shopify" | "bosta" | "whatsapp";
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

// ---- Integration Health Center ---------------------------------------------
// Types come from the API contract (`packages/contracts`), the same schemas
// the API's responses are checked against. Type-only: nothing is bundled.

export type {
  DomainFreshness,
  FreshnessLevel,
  HealthIssue,
  HealthMetricsResponse,
  HealthOverviewResponse,
  HealthProvider,
  HealthRun,
  HealthState,
  ProviderOverview,
} from "@saturn/contracts/integration-health";

/** The viewer's time zone, so days in charts and filters are their days. */
export function viewerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Africa/Cairo";
  } catch {
    return "Africa/Cairo";
  }
}

/** `GET /v1/integrations/health/overview`. */
export function getHealthOverview(signal?: AbortSignal): Promise<HealthOverviewResponse> {
  return apiFetch("/v1/integrations/health/overview", signal ? { signal } : {});
}

export interface RunListFilter {
  from?: string | undefined;
  to?: string | undefined;
  status?: HealthRun["status"][] | undefined;
  trigger?: HealthRun["trigger"][] | undefined;
  provider?: "shopify" | "bosta" | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

/** `GET /v1/integrations/health/runs` (server-side filters and keyset paging). */
export function listHealthRuns(filter: RunListFilter, signal?: AbortSignal): Promise<HealthRunsResponse> {
  return apiFetch("/v1/integrations/health/runs", {
    searchParams: {
      from: filter.from,
      to: filter.to,
      tz: filter.from || filter.to ? viewerTimeZone() : undefined,
      status: filter.status?.length ? filter.status.join(",") : undefined,
      trigger: filter.trigger?.length ? filter.trigger.join(",") : undefined,
      provider: filter.provider,
      cursor: filter.cursor,
      limit: filter.limit,
    },
    ...(signal ? { signal } : {}),
  });
}

/** `GET /v1/integrations/health/runs/:id`. */
export function getHealthRun(id: string, signal?: AbortSignal): Promise<{ run: HealthRun }> {
  return apiFetch(`/v1/integrations/health/runs/${encodeURIComponent(id)}`, signal ? { signal } : {});
}

/** `GET /v1/integrations/health/metrics`. */
export function getHealthMetrics(range: { from: string; to: string }, signal?: AbortSignal): Promise<HealthMetricsResponse> {
  return apiFetch("/v1/integrations/health/metrics", {
    searchParams: { from: range.from, to: range.to, tz: viewerTimeZone() },
    ...(signal ? { signal } : {}),
  });
}

/** What SATURN does by the clock. `error` never carries another business's words. */
export type JobState = "off" | "waiting" | "running" | "late" | "stuck" | "failing";
export interface JobView {
  key: string;
  everySeconds: number;
  state: JobState;
  nextDueAt: string;
  lastSuccessAt: string | null;
  lastFailedAt: string | null;
  lastError: "cut_off" | "fault" | null;
  failures: number;
  runs: { id: string; status: "running" | "completed" | "failed" | "cancelled"; startedAt: string; finishedAt: string | null; missed: number; error: string | null; problem: string | null }[];
}
export const getJobs = () => apiFetch<{ checkedAt: string; jobs: JobView[] }>("/v1/integrations/health/jobs");
