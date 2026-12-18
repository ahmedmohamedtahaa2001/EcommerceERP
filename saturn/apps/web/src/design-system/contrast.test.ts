// @vitest-environment node
import { describe, expect, it } from "vitest";
import { contrast, simulate, deltaE } from "./contrast";
import { auditPairs, auditSeries } from "./audit";

describe("contrast maths", () => {
  it("matches known WCAG ratios", () => {
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrast("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
    expect(contrast("#FFFFFF", "#FFFFFF")).toBe(1);
  });

  it("simulates colour blindness and measures distance", () => {
    expect(simulate("#808080", "deuteranopia")).toMatch(/^#(7F|80)(7F|80)(7F|80)$/);
    expect(deltaE("#FF0000", "#FF0000")).toBe(0);
    // Red and green collapse together for a deuteranope.
    expect(deltaE(simulate("#D64545", "deuteranopia"), simulate("#4EAD69", "deuteranopia"))).toBeLessThan(
      deltaE("#D64545", "#4EAD69"),
    );
  });
});

describe("token pairs meet WCAG 2.2 AA in both themes", () => {
  for (const r of auditPairs()) {
    it(`${r.theme}: ${r.where} (${r.fg} on ${r.bg})`, () => {
      expect(r.ratio, `${r.fgHex} on ${r.bgHex}`).toBeGreaterThanOrEqual(r.kind === "text" ? 4.5 : 3);
    });
  }
});

describe("chart series stay distinguishable", () => {
  for (const s of auditSeries()) {
    it(`${s.theme} / ${s.vision}: closest ${s.closest.join(" vs ")} ΔE ${s.minDeltaE.toFixed(1)}`, () => {
      expect(s.pass).toBe(true);
    });
  }
});
