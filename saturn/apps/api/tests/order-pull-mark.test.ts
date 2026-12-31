import { describe, expect, it } from "vitest";

import { MAX_CHANGED, newChanges, pullMark } from "../src/contexts/integration/integrations/shopify/order-backfill";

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

describe("a bulk edit in Shopify larger than one run", () => {
  /** Runs like the real pull: from 10 minutes before the mark, oldest change first, 50 a page. */
  function run(changes: number[], mark: Date): { mark: Date; lastRead: number; complete: boolean } {
    const from = mark.getTime() - 10 * 60_000;
    const list = changes.filter((t) => t >= from);
    let read = 0;
    let fresh = 0;
    while (read < list.length) {
      const page = list.slice(read, read + 50).map((t) => new Date(t).toISOString());
      read += page.length;
      fresh += newChanges(page, mark);
      const last = page.at(-1)!;
      if (read < list.length && fresh >= MAX_CHANGED) return { mark: pullMark(false, new Date(0), last)!, lastRead: list[read - 1]!, complete: false };
    }
    return { mark, lastRead: list.at(-1)!, complete: true };
  }

  it.each([["over three minutes", 60], ["in one second", 0]])("3,000 orders changed %s: the orders after them are read too", (_name, gapMs) => {
    const t0 = Date.parse("2026-12-31T10:00:00Z");
    const bulk = Array.from({ length: 3000 }, (_, i) => t0 + i * gapMs);
    const later = t0 + 3 * 60 * 60_000; // a refund three hours later
    let mark = new Date(t0 - 60_000);
    let runs = 0;
    for (;;) {
      const r = run([...bulk, later], mark);
      runs += 1;
      mark = r.mark;
      if (r.complete) {
        expect(r.lastRead).toBe(later);
        break;
      }
      expect(runs).toBeLessThan(4);
    }
  });
});
