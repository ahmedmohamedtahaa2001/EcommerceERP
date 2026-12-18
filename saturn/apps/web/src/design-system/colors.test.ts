// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FAMILIES, palette, SHADES, families, adjusted, hexOf } from "./tokens/colors.primitives";
import { SEMANTIC_NAMES, pairs } from "./tokens/colors.semantic";
import { dataviz } from "./tokens/colors.dataviz";
import { components } from "./tokens/colors.components";
import { luminance } from "./contrast";
import { THEMED_NAMES, themes } from "./themes";

describe("primitive palette", () => {
  it("has 12 families of 10 valid hex shades (120 tokens)", () => {
    expect(FAMILIES).toHaveLength(12);
    let count = 0;
    for (const f of FAMILIES) {
      expect(Object.keys(palette[f]).map(Number)).toEqual([...SHADES]);
      for (const s of SHADES) {
        expect(palette[f][s]).toMatch(/^#[0-9A-F]{6}$/);
        count++;
      }
    }
    expect(count).toBe(120);
  });

  it("gets darker from 50 to 900 in every family", () => {
    for (const f of FAMILIES) {
      const l = SHADES.map((s) => luminance(palette[f][s]));
      for (let i = 1; i < l.length; i++) expect(l[i], `${f}.${SHADES[i]}`).toBeLessThan(l[i - 1]!);
    }
  });

  it("documents every family and records each adjustment", () => {
    for (const f of FAMILIES) expect(families[f].purpose.length).toBeGreaterThan(10);
    for (const a of adjusted) expect(hexOf(a.ref)).toBe(a.to);
  });
});

describe("semantic and component tokens", () => {
  it("resolve to a primitive in both themes", () => {
    for (const name of THEMED_NAMES) {
      expect(themes.light[name]!.hex).toMatch(/^#[0-9A-F]{6}$/);
      expect(themes.dark[name]!.hex).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it("component tokens point only at semantic or chart tokens", () => {
    const known = new Set<string>([...SEMANTIC_NAMES, ...Object.keys(dataviz)]);
    for (const parts of Object.values(components)) for (const ref of Object.values(parts)) expect(known.has(ref), ref).toBe(true);
  });

  it("audit pairs reference real tokens", () => {
    for (const p of pairs) {
      expect(themes.light[p.fg], p.fg).toBeDefined();
      expect(themes.light[p.bg], p.bg).toBeDefined();
    }
  });

  it("the dark theme is designed, not a copy of the light one", () => {
    const same = THEMED_NAMES.filter((n) => themes.light[n]!.ref === themes.dark[n]!.ref);
    // Only the always-dark sidebar and a few fixed accents may match.
    expect(same.every((n) => n.startsWith("shell.") || /premiumAccent|primaryMuted|overlay|tooltip(Up|Down)/.test(n)), same.join(", ")).toBe(true);
  });
});
