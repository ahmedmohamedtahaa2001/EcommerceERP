import { describe, expect, it } from "vitest";

import { bundleCode, checkRollUse, layFabric, layNumber, layPieces, splitBundles } from "../src/manufacturing";

describe("lays", () => {
  it("multiplies the marker ratio by the plies", () => {
    const pieces = layPieces(
      [
        { variantId: "m", pieces: 2 },
        { variantId: "l", pieces: 1 },
      ],
      40,
    );
    expect(Object.fromEntries(pieces)).toEqual({ m: 80, l: 40 });
  });

  it("numbers lays and bundles after the order", () => {
    expect(layNumber("MO-2026-0001", 2)).toBe("MO-2026-0001-L2");
    expect(bundleCode("MO-2026-0001-L2", 7)).toBe("MO-2026-0001-L2-007");
    expect(bundleCode("X-L1", 1234)).toBe("X-L1-1234");
  });

  it("knows the fabric a lay takes", () => {
    expect(layFabric(152, 40)).toBe(6080);
  });
});

describe("bundles", () => {
  it("splits pieces into bundles, the last one smaller", () => {
    expect(splitBundles(85, 20)).toEqual([20, 20, 20, 20, 5]);
    expect(splitBundles(40, 20)).toEqual([20, 20]);
    expect(splitBundles(7, 20)).toEqual([7]);
  });

  it("makes nothing from nonsense", () => {
    expect(splitBundles(0, 20)).toEqual([]);
    expect(splitBundles(10, 0)).toEqual([]);
    expect(splitBundles(2.5, 1)).toEqual([]);
  });
});

describe("using a roll on a lay", () => {
  const base = { plies: 10, plyLength: 150, endBit: 30, remnant: 0, heldByOrder: 2000 };

  it("accepts what the order holds of the roll", () => {
    expect(checkRollUse(base)).toBeNull();
    expect(checkRollUse({ ...base, remnant: 470 })).toBeNull(); // exactly 2000
  });

  it("refuses more than the order holds", () => {
    expect(checkRollUse({ ...base, remnant: 471 })).toBe("exceeds-issued");
  });

  it("refuses zero plies and negative lengths", () => {
    expect(checkRollUse({ ...base, plies: 0 })).toBe("plies-not-positive");
    expect(checkRollUse({ ...base, endBit: -1 })).toBe("negative-length");
  });
});
