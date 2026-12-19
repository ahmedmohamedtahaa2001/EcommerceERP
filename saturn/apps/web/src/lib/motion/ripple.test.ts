// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { rippleGeometry, spawnRipple } from "./ripple";

describe("rippleGeometry", () => {
  it("covers the far corner from the press point", () => {
    const g = rippleGeometry({ left: 0, top: 0, width: 100, height: 40 }, 0, 0);
    expect(g.size).toBe(Math.ceil(Math.hypot(100, 40) * 2));
    expect(g.left).toBe(-g.size / 2);
    expect(g.top).toBe(-g.size / 2);
  });

  it("centres on a press in the middle", () => {
    const g = rippleGeometry({ left: 10, top: 10, width: 100, height: 100 }, 60, 60);
    expect(g.left + g.size / 2).toBe(50);
    expect(g.top + g.size / 2).toBe(50);
  });
});

describe("spawnRipple", () => {
  it("adds a decorative span that removes itself", async () => {
    const host = document.createElement("button");
    document.body.appendChild(host);
    const span = spawnRipple(host, 5, 5);
    expect(span.getAttribute("aria-hidden")).toBe("true");
    expect(host.contains(span)).toBe(true);
    span.dispatchEvent(new Event("animationend"));
    expect(host.contains(span)).toBe(false);
  });
});
