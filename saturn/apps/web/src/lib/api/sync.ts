import { apiFetch } from "./client";

// The sync status types come from the API contract (`packages/contracts`),
// the same schema the API's response builder is checked against, so the
// console and the API cannot drift apart. Type-only: nothing is bundled.
import type { SyncStatusResponse } from "@saturn/contracts/sync";

/** `GET /v1/sync/status`. */
export type SyncState = SyncStatusResponse;
/** One sync run (any status). */
export type SyncRun = NonNullable<SyncStatusResponse["last"]>;
/** A sync going on now, with how long it has run (server clock). */
export type ActiveSyncRun = NonNullable<SyncStatusResponse["activeRun"]>;
export type SyncStep = SyncRun["steps"][number];
export type SyncStatus = SyncRun["status"];
export type SyncTrigger = SyncRun["trigger"];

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
