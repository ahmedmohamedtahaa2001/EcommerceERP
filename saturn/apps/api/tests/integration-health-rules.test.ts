import { describe, expect, it } from "vitest";

import { type HealthFacts, healthOf } from "../src/contexts/integration/health/rules";

const now = new Date("2026-12-17T12:00:00Z");
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000).toISOString();
const healthy: HealthFacts = {
  connected: true,
  lastError: null,
  lastSuccessAt: minutesAgo(5),
  pendingEdits: 2,
  failedEdits: 0,
  oldestPendingEditAt: minutesAgo(1),
  waitingWebhooks: 1,
  deadWebhooks: 0,
  oldestWaitingWebhookAt: minutesAgo(0.5),
  failedImports: 0,
};

describe("integration health rules (pure)", () => {
  it("is off when not connected, ok when fresh and nothing is stuck", () => {
    expect(healthOf({ ...healthy, connected: false, lastError: "x" }, now)).toEqual({ level: "off", reasons: [] });
    expect(healthOf(healthy, now)).toEqual({ level: "ok", reasons: [] });
  });

  it("is delayed when data is old or edits/webhooks wait too long", () => {
    expect(healthOf({ ...healthy, lastSuccessAt: minutesAgo(200) }, now)).toEqual({ level: "delayed", reasons: ["stale-sync"] });
    expect(healthOf({ ...healthy, lastSuccessAt: null }, now).reasons).toEqual(["stale-sync"]);
    expect(healthOf({ ...healthy, oldestPendingEditAt: minutesAgo(45) }, now).reasons).toEqual(["slow-edits"]);
    expect(healthOf({ ...healthy, oldestWaitingWebhookAt: minutesAgo(15) }, now).reasons).toEqual(["slow-webhooks"]);
  });

  it("needs attention when something failed for good; delays are listed too", () => {
    const v = healthOf({ ...healthy, failedEdits: 1, deadWebhooks: 2, lastSuccessAt: minutesAgo(500) }, now);
    expect(v.level).toBe("attention");
    expect(v.reasons).toEqual(["failed-edits", "dead-webhooks", "stale-sync"]);
    expect(healthOf({ ...healthy, lastError: "token expired" }, now).reasons).toEqual(["connection-error"]);
    expect(healthOf({ ...healthy, failedImports: 3 }, now).reasons).toEqual(["failed-imports"]);
  });
});
