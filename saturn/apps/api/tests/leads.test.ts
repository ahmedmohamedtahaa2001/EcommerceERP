import { describe, expect, it } from "vitest";

import {
  LEAD_STAGES,
  LEAD_TRANSITIONS,
  canMoveLead,
} from "../src/contexts/customers/leads/service";

describe("Lead stages (MR-05)", () => {
  it("follows the lead-to-order flow forward", () => {
    expect(canMoveLead("new", "assigned")).toBe(true);
    expect(canMoveLead("assigned", "in_contact")).toBe(true);
    expect(canMoveLead("in_contact", "qualified")).toBe(true);
    expect(canMoveLead("quote", "order_created")).toBe(true);
    expect(canMoveLead("order_created", "won")).toBe(true);
  });

  it("refuses to skip stages", () => {
    expect(canMoveLead("new", "quote")).toBe(false);
    expect(canMoveLead("assigned", "won")).toBe(false);
  });

  it("can be lost from any open stage", () => {
    for (const stage of LEAD_STAGES) {
      if (stage === "won" || stage === "lost") continue;
      expect(canMoveLead(stage, "lost"), stage).toBe(true);
    }
  });

  it("keeps won and lost terminal", () => {
    expect(LEAD_TRANSITIONS.won).toEqual([]);
    expect(LEAD_TRANSITIONS.lost).toEqual([]);
  });

  it("has a transition entry for every stage", () => {
    expect(Object.keys(LEAD_TRANSITIONS).sort()).toEqual([...LEAD_STAGES].sort());
  });
});

import {
  DEFAULT_LEAD_ROUTING,
  nextRoundRobin,
  resolveRoutingConfig,
} from "../src/contexts/customers/leads/service";

describe("Lead routing (MR-06)", () => {
  it("starts with the first agent when nothing was assigned yet", () => {
    expect(nextRoundRobin(["b", "a", "c"], null)).toBe("a");
  });

  it("moves to the next agent and wraps around", () => {
    expect(nextRoundRobin(["a", "b", "c"], "a")).toBe("b");
    expect(nextRoundRobin(["a", "b", "c"], "c")).toBe("a");
  });

  it("skips to the next available agent when the last one left", () => {
    expect(nextRoundRobin(["a", "c"], "b")).toBe("a");
  });

  it("returns null when no agent is on shift", () => {
    expect(nextRoundRobin([], "a")).toBeNull();
  });

  it("uses the defaults for missing routing settings", () => {
    expect(resolveRoutingConfig({})).toEqual(DEFAULT_LEAD_ROUTING);
    expect(resolveRoutingConfig({ offShiftUserIds: ["u1"] }).offShiftUserIds).toEqual(["u1"]);
  });
});
