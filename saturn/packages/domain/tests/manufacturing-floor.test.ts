import { describe, expect, it } from "vitest";

import {
  bundleFinished,
  bundleNextSteps,
  canMoTransition,
  checkBundleRecord,
  childBundleCode,
} from "../src/manufacturing";

// cut → (print ∥ embroider) → sew → pack
const steps = ["cut", "print", "embroider", "sew", "pack"];
const links = [
  { from: "cut", to: "print" },
  { from: "cut", to: "embroider" },
  { from: "print", to: "sew" },
  { from: "embroider", to: "sew" },
  { from: "sew", to: "pack" },
];
const none = new Set<string>();

describe("where a bundle goes next", () => {
  it("starts at the first step", () => {
    expect(bundleNextSteps(steps, links, none, none)).toEqual(["cut"]);
  });

  it("opens parallel steps together", () => {
    expect(bundleNextSteps(steps, links, new Set(["cut"]), none).sort()).toEqual(["embroider", "print"]);
  });

  it("holds a merge step until every branch is passed", () => {
    expect(bundleNextSteps(steps, links, new Set(["cut", "print"]), none)).toEqual(["embroider"]);
    expect(bundleNextSteps(steps, links, new Set(["cut", "print", "embroider"]), none)).toEqual(["sew"]);
  });

  it("goes straight through a skipped step", () => {
    expect(bundleNextSteps(steps, links, new Set(["cut", "print"]), new Set(["embroider"]))).toEqual(["sew"]);
  });

  it("knows when the bundle is through", () => {
    expect(bundleFinished(steps, new Set(["cut", "print", "sew", "pack"]), new Set(["embroider"]))).toBe(true);
    expect(bundleFinished(steps, new Set(["cut", "print", "sew"]), new Set(["embroider"]))).toBe(false);
    expect(bundleNextSteps(steps, links, new Set(steps), none)).toEqual([]);
  });
});

describe("recording a bundle", () => {
  it("accounts for every piece", () => {
    expect(checkBundleRecord(20, { good: 17, rework: 2, scrap: 1, hold: 0 })).toBeNull();
    expect(checkBundleRecord(20, { good: 17, rework: 2, scrap: 0, hold: 0 })).toBe("must-account-for-bundle");
    expect(checkBundleRecord(20, { good: 21, rework: 0, scrap: 0, hold: 0 })).toBe("must-account-for-bundle");
  });

  it("refuses parts of pieces and negatives", () => {
    expect(checkBundleRecord(2, { good: 1.5, rework: 0.5, scrap: 0, hold: 0 })).toBe("not-whole");
    expect(checkBundleRecord(2, { good: 3, rework: -1, scrap: 0, hold: 0 })).toBe("negative");
  });

  it("names child bundles after the parent", () => {
    expect(childBundleCode("MO-1-L1-001", "rework", 1)).toBe("MO-1-L1-001-R1");
    expect(childBundleCode("MO-1-L1-001", "hold", 2)).toBe("MO-1-L1-001-H2");
  });
});

describe("holding an order", () => {
  it("holds a running order and resumes it", () => {
    expect(canMoTransition("released", "on_hold")).toBe(true);
    expect(canMoTransition("in_progress", "on_hold")).toBe(true);
    expect(canMoTransition("on_hold", "in_progress")).toBe(true);
    expect(canMoTransition("on_hold", "released")).toBe(true);
    expect(canMoTransition("on_hold", "completed")).toBe(false);
    expect(canMoTransition("draft", "on_hold")).toBe(false);
  });
});
