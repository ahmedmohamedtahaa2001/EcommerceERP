import { describe, expect, it } from "vitest";

import { canEncode, code128Bars, code128Values, PATTERNS } from "./code128";

describe("Code 128 table", () => {
  it("has 107 symbols, each 11 modules wide (stop: 13)", () => {
    expect(PATTERNS).toHaveLength(107);
    PATTERNS.forEach((p, i) => {
      const sum = [...p].reduce((s, d) => s + Number(d), 0);
      expect(sum, `symbol ${i}`).toBe(i === 106 ? 13 : 11);
      // Starts with a bar and alternates bar/space: 6 widths (stop 7), each 1–4 modules.
      expect(p.length).toBe(i === 106 ? 7 : 6);
      expect([...p].every((d) => Number(d) >= 1 && Number(d) <= 4)).toBe(true);
    });
  });

  it("never repeats a symbol", () => {
    expect(new Set(PATTERNS).size).toBe(107);
  });

  it("has an even number of bar modules per symbol (Code 128 parity)", () => {
    PATTERNS.slice(0, 106).forEach((p, i) => {
      const bars = Number(p[0]) + Number(p[2]) + Number(p[4]);
      expect(bars % 2, `symbol ${i}`).toBe(0);
    });
  });
});

describe("encoding", () => {
  it("computes the checksum: start B + Σ position × value, mod 103", () => {
    // "AB": A = 33, B = 34 → (104 + 33×1 + 34×2) mod 103 = 205 mod 103 = 102.
    expect(code128Values("AB")).toEqual([104, 33, 34, 102, 106]);
  });

  it("encodes a bundle code", () => {
    const values = code128Values("MO-2026-0001-L1-001");
    expect(values[0]).toBe(104);
    expect(values.at(-1)).toBe(106);
    expect(values).toHaveLength(19 + 3);
  });

  it("refuses what set B can't carry", () => {
    expect(canEncode("")).toBe(false);
    expect(canEncode("كود")).toBe(false);
    expect(() => code128Values("é")).toThrow();
  });

  it("lays bars out left to right inside the quiet zones", () => {
    const { bars, width } = code128Bars("A");
    // start + A + checksum = 3 × 11, stop 13, quiet 2 × 10.
    expect(width).toBe(3 * 11 + 13 + 20);
    expect(bars[0]!.x).toBe(10);
    for (let i = 1; i < bars.length; i++) expect(bars[i]!.x).toBeGreaterThan(bars[i - 1]!.x);
  });
});
