import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatRelative } from "./index";

describe("formatRelative", () => {
  const now = new Date("2026-11-13T12:00:00Z");
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  const ago = (seconds: number) =>
    new Date(now.getTime() - seconds * 1000).toISOString();

  it("picks the right unit for every age", () => {
    expect(formatRelative(ago(30), "en")).toBe("30 seconds ago");
    expect(formatRelative(ago(4 * 60), "en")).toBe("4 minutes ago");
    expect(formatRelative(ago(3 * 3600), "en")).toBe("3 hours ago");
    expect(formatRelative(ago(2 * 86400), "en")).toBe("2 days ago");
    expect(formatRelative(ago(400 * 86400), "en")).toBe("last year");
  });

  it("speaks Arabic", () => {
    expect(formatRelative(ago(4 * 60), "ar")).toContain("دقائق");
  });
});
