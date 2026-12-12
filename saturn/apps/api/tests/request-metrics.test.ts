import { describe, expect, it } from "vitest";

import { RequestMetrics, percentile } from "../src/contexts/platform/observability/request-metrics";

describe("Request metrics", () => {
  it("picks nearest-rank percentiles", () => {
    const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(100);
    expect(percentile([], 50)).toBeNull();
  });

  it("splits 4xx and 5xx and computes the error rate", () => {
    const m = new RequestMetrics();
    m.record("GET /a", 200, 5);
    m.record("GET /a", 404, 7);
    m.record("GET /a", 500, 9);
    const [stats] = m.snapshot();
    expect(stats).toMatchObject({ count: 3, clientErrors: 1, serverErrors: 1, errorRate: 0.667 });
  });

  it("reports nulls when a route has no samples", () => {
    expect(new RequestMetrics().totals()).toEqual({
      requests: 0,
      clientErrors: 0,
      serverErrors: 0,
      errorRate: null,
    });
  });

  it("keeps only the newest samples", () => {
    const m = new RequestMetrics(3);
    for (const ms of [1, 2, 3, 100]) m.record("GET /b", 200, ms);
    expect(m.snapshot()[0]!.p95Ms).toBe(100);
    expect(m.snapshot()[0]!.avgMs).toBe(35);
  });
});
