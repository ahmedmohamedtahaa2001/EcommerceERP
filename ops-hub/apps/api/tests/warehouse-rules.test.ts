import { describe, expect, it } from "vitest";

import {
  handoverMetCutoff,
  matchScans,
  parseCutoff,
  ratePerHour,
} from "../src/warehouse/rules";

describe("Scan matching (MR-14)", () => {
  const order = [
    { barcode: "BLK-M", quantity: 1 },
    { barcode: "WHT-L", quantity: 2 },
  ];

  it("matches when every item is scanned exactly", () => {
    expect(matchScans(order, ["BLK-M", "WHT-L", "WHT-L"]).ok).toBe(true);
  });

  it("refuses a wrong size: black L scanned for black M", () => {
    const result = matchScans(order, ["BLK-L", "WHT-L", "WHT-L"]);
    expect(result.ok).toBe(false);
    expect(result.missing).toEqual([{ barcode: "BLK-M", quantity: 1 }]);
    expect(result.unexpected).toEqual([{ barcode: "BLK-L", quantity: 1 }]);
  });

  it("reports a short quantity as missing", () => {
    expect(matchScans(order, ["BLK-M", "WHT-L"]).missing).toEqual([
      { barcode: "WHT-L", quantity: 1 },
    ]);
  });

  it("reports an extra unit as unexpected", () => {
    expect(matchScans(order, ["BLK-M", "WHT-L", "WHT-L", "WHT-L"]).unexpected).toEqual([
      { barcode: "WHT-L", quantity: 1 },
    ]);
  });
});

describe("Handover cutoff (MR-16)", () => {
  it("parses HH:MM and rejects anything else", () => {
    expect(parseCutoff("18:00")).toBe(1080);
    expect(parseCutoff("25:00")).toBeNull();
    expect(parseCutoff("6pm")).toBeNull();
  });

  it("counts a handover before the cutoff as on time", () => {
    const packed = new Date("2026-11-10T09:00:00Z");
    expect(handoverMetCutoff(packed, new Date("2026-11-10T16:00:00Z"), "18:00")).toBe(true);
  });

  it("counts a handover after the cutoff as late", () => {
    const packed = new Date("2026-11-10T09:00:00Z");
    expect(handoverMetCutoff(packed, new Date("2026-11-10T19:00:00Z"), "18:00")).toBe(false);
  });

  it("treats a malformed cutoff as not met", () => {
    expect(handoverMetCutoff(new Date(), new Date(), "nope")).toBe(false);
  });
});

describe("Worker rates (MR-16)", () => {
  it("divides units by the span in hours", () => {
    const first = new Date("2026-11-10T09:00:00Z");
    const last = new Date("2026-11-10T11:00:00Z");
    expect(ratePerHour(120, first, last)).toBe(60);
  });

  it("counts a span under an hour as one hour", () => {
    const first = new Date("2026-11-10T09:00:00Z");
    const last = new Date("2026-11-10T09:10:00Z");
    expect(ratePerHour(12, first, last)).toBe(12);
  });
});
