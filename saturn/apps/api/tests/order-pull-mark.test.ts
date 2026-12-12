import { describe, expect, it } from "vitest";

import { pullMark } from "../src/contexts/integration/integrations/shopify/order-backfill";

describe("pullMark (where the next Shopify order pull starts)", () => {
  const startedAt = new Date("2026-12-09T10:00:00Z");

  it("uses the run's start after a complete pass", () => {
    expect(pullMark(true, startedAt, "2026-12-09T09:59:00Z")).toEqual(startedAt);
  });

  it("resumes from the last processed order when the run was cut off", () => {
    expect(pullMark(false, startedAt, "2026-11-01T08:00:00Z")).toEqual(new Date("2026-11-01T08:00:00Z"));
  });

  it("keeps the previous mark when nothing was processed", () => {
    expect(pullMark(false, startedAt, null)).toBeNull();
  });
});
