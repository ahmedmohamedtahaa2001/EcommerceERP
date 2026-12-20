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

/** A run going on now, with how long it has run (server clock). */
export interface ActiveSyncRun extends SyncRun {
  elapsedMs: number;
}

/** `GET /v1/sync/status` (contract: `syncStatusResponseSchema`). */
export interface SyncState {
  /** A sync going on now, on any server (its lock is held). */
  activeRun: ActiveSyncRun | null;
  /** The newest finished result: success, partial or failed. */
  lastCompletedRun: SyncRun | null;
  /** The newest run a stopped server cut off, when newer than the last result. */
  lastInterruption: SyncRun | null;
  /** @deprecated same as `activeRun`; kept for older consoles. */
  running: SyncRun | null;
  /** @deprecated same as `lastCompletedRun`; kept for older consoles. */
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
