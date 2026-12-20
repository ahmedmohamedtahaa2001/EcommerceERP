import { describe, expect, it } from "vitest";

import type { SyncRun } from "../lib/api/sync";
import { completedRun, durationParts, syncHeadline } from "./sync-headline";

const at = (min: number) => new Date(Date.UTC(2026, 11, 20, 12, 0) - min * 60_000).toISOString();
const runOf = <S extends SyncRun["status"]>(status: S, minutesAgo: number): SyncRun & { status: S } => ({
  id: `r-${status}-${minutesAgo}`,
  trigger: "scheduled",
  status,
  requestedBy: null,
  startedAt: at(minutesAgo + 1),
  finishedAt: status === "running" ? null : at(minutesAgo),
  durationMs: 60_000,
  steps: [],
  error: null,
});
const now = Date.UTC(2026, 11, 20, 12, 0);
const opts = { starting: false, receivedAt: now, now };
const state = (s: Partial<Parameters<typeof syncHeadline>[0] & object>) => ({
  activeRun: null,
  lastCompletedRun: null,
  lastInterruption: null,
  inProgress: false,
  ...s,
});

describe("sync headline", () => {
  it("a sync running 42 minutes says so, counting time since the answer arrived", () => {
    const h = syncHeadline(state({ activeRun: { ...runOf("running", 0), elapsedMs: 41 * 60_000 }, inProgress: true }), {
      ...opts,
      now: now + 60_000,
    });
    expect(h).toMatchObject({ key: "sync.runningFor", minutes: 42, tone: "running" });
  });

  it("a run past 30 minutes is still shown as running", () => {
    const h = syncHeadline(state({ activeRun: { ...runOf("running", 0), elapsedMs: 95 * 60_000 }, inProgress: true }), opts);
    expect(h).toMatchObject({ key: "sync.runningFor", minutes: 95 });
  });

  it("lock taken, row not written yet, or the button just pressed: syncing", () => {
    expect(syncHeadline(state({ inProgress: true }), opts).key).toBe("sync.running");
    expect(syncHeadline(state({}), { ...opts, starting: true }).key).toBe("sync.running");
  });

  it("an interruption newer than the last result is shown as an interruption", () => {
    const h = syncHeadline(state({ lastCompletedRun: runOf("success", 70), lastInterruption: runOf("interrupted", 5) }), opts);
    expect(h).toMatchObject({ key: "sync.interrupted", tone: "interrupted", when: at(5) });
  });

  it("success, partial and failure each say what happened, with when", () => {
    expect(syncHeadline(state({ lastCompletedRun: runOf("success", 5) }), opts)).toMatchObject({ key: "sync.lastSynced", chipKey: "sync.chip", tone: "success" });
    expect(syncHeadline(state({ lastCompletedRun: runOf("partial", 5) }), opts)).toMatchObject({ key: "sync.lastPartial", tone: "partial" });
    expect(syncHeadline(state({ lastCompletedRun: runOf("failed", 5) }), opts)).toMatchObject({ key: "sync.lastFailed", tone: "failed" });
  });

  it("nothing yet", () => {
    expect(syncHeadline(state({}), opts)).toMatchObject({ key: "sync.never", tone: "none" });
    expect(syncHeadline(undefined, opts)).toMatchObject({ key: "sync.never" });
  });

  it("an older server's `last` counts only when it is a finished result", () => {
    expect(completedRun({ lastCompletedRun: null, last: runOf("partial", 5) })?.status).toBe("partial");
    expect(completedRun({ lastCompletedRun: null, last: runOf("running", 0) })).toBeNull();
    expect(completedRun(undefined)).toBeNull();
  });

  it("durations: minutes under an hour, then hours and minutes; never zero", () => {
    expect(durationParts(42)).toEqual({ hours: 0, minutes: 42 });
    expect(durationParts(95)).toEqual({ hours: 1, minutes: 35 });
    expect(durationParts(120)).toEqual({ hours: 2, minutes: 0 });
    expect(durationParts(0)).toEqual({ hours: 0, minutes: 1 });
  });
});
