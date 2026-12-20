import type { SyncState } from "../lib/api/sync";

/** The colour the dot shows. */
export type SyncTone = "running" | "success" | "partial" | "failed" | "interrupted" | "none";

/**
 * Minutes as the parts of a duration: under an hour only minutes, else
 * hours and minutes ("1 h 35 min"). Pure, for tests.
 */
export function durationParts(minutes: number): { hours: number; minutes: number } {
  const whole = Math.max(1, Math.floor(minutes));
  return { hours: Math.floor(whole / 60), minutes: whole % 60 };
}

type CompletedRun = NonNullable<SyncState["lastCompletedRun"]>;

/**
 * The last completed sync, also from a server older than this console
 * (during a deploy it answers only `last`, which was always a finished run).
 */
export function completedRun(data: Pick<SyncState, "lastCompletedRun" | "last"> | undefined): CompletedRun | null {
  if (data?.lastCompletedRun) return data.lastCompletedRun;
  const old = data?.last;
  return old && (old.status === "success" || old.status === "partial" || old.status === "failed") ? { ...old, status: old.status } : null;
}

/** What the top bar says: an i18n key, its parameters, and a colour. */
export interface SyncHeadline {
  /** Long form (panel, tooltip). */
  key: string;
  /** Compact form (the chip in the top bar). */
  chipKey: string;
  /** `when` is an ISO time to show as relative; `minutes` an elapsed count. */
  when: string | null;
  minutes: number | null;
  tone: SyncTone;
}

/**
 * Picks the one thing to tell people, in this order:
 * 1. a sync running now: "Running for 42 min" (elapsed from the server,
 *    plus the time since this answer arrived);
 * 2. an interruption newer than the last result: "Last sync was interrupted";
 * 3. the last result: synced / partly synced / failed, with when;
 * 4. nothing yet.
 * Pure, for tests.
 */
export function syncHeadline(
  data: Pick<SyncState, "activeRun" | "lastCompletedRun" | "lastInterruption" | "inProgress"> | undefined,
  options: { starting: boolean; receivedAt: number; now: number },
): SyncHeadline {
  const active = data?.activeRun ?? null;
  if (active) {
    const elapsedMs = active.elapsedMs + Math.max(0, options.now - options.receivedAt);
    return { key: "sync.runningFor", chipKey: "sync.chipRunningFor", when: null, minutes: Math.floor(elapsedMs / 60_000), tone: "running" };
  }
  if (data?.inProgress || options.starting) {
    // The lock is taken but the run has not written its start yet.
    return { key: "sync.running", chipKey: "sync.running", when: null, minutes: null, tone: "running" };
  }
  const interruption = data?.lastInterruption ?? null;
  if (interruption) {
    return {
      key: "sync.interrupted",
      chipKey: "sync.chipInterrupted",
      when: interruption.finishedAt ?? interruption.startedAt,
      minutes: null,
      tone: "interrupted",
    };
  }
  const last = data?.lastCompletedRun ?? null;
  if (last?.finishedAt) {
    if (last.status === "partial") return { key: "sync.lastPartial", chipKey: "sync.chipPartial", when: last.finishedAt, minutes: null, tone: "partial" };
    if (last.status === "failed") return { key: "sync.lastFailed", chipKey: "sync.chipFailed", when: last.finishedAt, minutes: null, tone: "failed" };
    return { key: "sync.lastSynced", chipKey: "sync.chip", when: last.finishedAt, minutes: null, tone: "success" };
  }
  return { key: "sync.never", chipKey: "sync.never", when: null, minutes: null, tone: "none" };
}
