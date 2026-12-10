import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatDayAndTime, formatRelative } from "./index";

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

describe("formatDayAndTime", () => {
  const now = new Date(2026, 11, 20, 12, 0);
  it("shows day/month and the clock time, with the year only when it is not this year", () => {
    const placed = new Date(2026, 11, 18, 15, 0).toISOString();
    expect(formatDayAndTime(placed, "en", now)).toEqual({ date: "18/12", time: expect.stringMatching(/^3:00\s?PM$/i) });
    const older = new Date(2025, 11, 18, 9, 5).toISOString();
    expect(formatDayAndTime(older, "en", now).date).toBe("18/12/2025");
    expect(formatDayAndTime(older, "en", now).time).toMatch(/^9:05\s?AM$/i);
  });
  it("uses Arabic digits in Arabic", () => {
    const placed = new Date(2026, 11, 18, 15, 0).toISOString();
    const { date, time } = formatDayAndTime(placed, "ar", now);
    expect(date.replace(/[\u200e\u200f]/g, "")).toBe("١٨/١٢");
    expect(time).toContain("٣:٠٠");
  });
});
