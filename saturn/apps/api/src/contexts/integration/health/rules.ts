/** How healthy one connection is, from facts the server already stores. Pure. */
export type HealthLevel = "off" | "ok" | "delayed" | "attention";

export interface HealthFacts {
  connected: boolean;
  /** Last error the connection itself reported (test, token, Bosta pass), if any. */
  lastError: string | null;
  /** Last time data came in successfully (sync step or Bosta pass). */
  lastSuccessAt: string | null;
  /** Edits waiting to go out, and edits that gave up. */
  pendingEdits: number;
  failedEdits: number;
  oldestPendingEditAt: string | null;
  /** Webhooks waiting, and webhooks that gave up. */
  waitingWebhooks: number;
  deadWebhooks: number;
  oldestWaitingWebhookAt: string | null;
  /** Order imports that keep failing. */
  failedImports: number;
}

export const STALE_SYNC_MS = 3 * 60 * 60_000;
export const SLOW_EDIT_MS = 30 * 60_000;
export const SLOW_WEBHOOK_MS = 10 * 60_000;

export interface HealthVerdict {
  level: HealthLevel;
  /** Stable reason codes; the console turns them into words (ar/en). */
  reasons: string[];
}

function olderThan(at: string | null, ms: number, now: Date): boolean {
  return at !== null && now.getTime() - Date.parse(at) > ms;
}

export function healthOf(facts: HealthFacts, now: Date): HealthVerdict {
  if (!facts.connected) return { level: "off", reasons: [] };
  const attention: string[] = [];
  const delayed: string[] = [];
  if (facts.lastError) attention.push("connection-error");
  if (facts.failedEdits > 0) attention.push("failed-edits");
  if (facts.deadWebhooks > 0) attention.push("dead-webhooks");
  if (facts.failedImports > 0) attention.push("failed-imports");
  if (facts.lastSuccessAt === null || olderThan(facts.lastSuccessAt, STALE_SYNC_MS, now)) delayed.push("stale-sync");
  if (olderThan(facts.oldestPendingEditAt, SLOW_EDIT_MS, now)) delayed.push("slow-edits");
  if (olderThan(facts.oldestWaitingWebhookAt, SLOW_WEBHOOK_MS, now)) delayed.push("slow-webhooks");
  if (attention.length > 0) return { level: "attention", reasons: [...attention, ...delayed] };
  if (delayed.length > 0) return { level: "delayed", reasons: delayed };
  return { level: "ok", reasons: [] };
}
