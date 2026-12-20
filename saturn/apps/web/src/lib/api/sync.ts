import { apiFetch } from "./client";

export type SyncTrigger = "manual" | "scheduled" | "change" | "startup";
export type SyncStatus = "running" | "success" | "partial" | "failed" | "interrupted";

export interface SyncStep {
  name: "edits" | "products" | "costs" | "customers" | "stock" | "orders" | "order-status" | "deliveries" | "order-history";
  status: "success" | "failed" | "skipped";
  durationMs: number;
  summary: string;
  error: string | null;
}

export interface SyncRun {
  id: string;
  trigger: SyncTrigger;
  status: SyncStatus;
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  steps: SyncStep[];
  error: string | null;
}

export interface SyncState {
  running: SyncRun | null;
  last: SyncRun | null;
  inProgress: boolean;
  connections: { shopify: boolean; bosta: boolean };
  nextScheduledAt: string | null;
}

/** `POST /v1/sync/run`: sync everything now (joins a running sync). */
export function runSync(): Promise<{ started: boolean; reason?: string }> {
  return apiFetch("/v1/sync/run", { method: "POST" });
}

/** `GET /v1/sync/status`. */
export function getSyncStatus(): Promise<SyncState> {
  return apiFetch("/v1/sync/status");
}

/** `GET /v1/sync/runs`. */
export function listSyncRuns(limit = 20): Promise<{ runs: SyncRun[] }> {
  return apiFetch("/v1/sync/runs", { searchParams: { limit } });
}
