import { readdirSync, readFileSync } from "node:fs";

import { DOMAIN_EVENT_TYPES, DOMAIN_EVENTS, EVENT_DOMAINS, eventProblem, FLOW_TRIGGERS, flowProblems, QUIET_REASONS, readGraph, TRIGGER_EVENTS, type FlowGraph } from "@saturn/contracts";
import { describe, expect, it } from "vitest";

// Every migration: an event may be added by a later one.
const folder = new URL("../../../supabase/migrations/", import.meta.url);
const sql = readdirSync(folder).sort().map((f) => readFileSync(new URL(f, folder), "utf8")).filter((text) => text.includes("emit_domain_event(")).join("\n");

describe("the contract of domain events", () => {
  it("knows every event the database writes, with the domain that writes it", () => {
    const written = sql.split("perform emit_domain_event(").slice(1).map((call) => /^([\s\S]*?)'([a-z]+)',\s*'([a-z_]+)',/.exec(call)!);
    expect(written.length).toBeGreaterThanOrEqual(25);
    for (const [, before, domain, aggregate] of written) {
      const types = [...before!.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]!);
      expect(types.length, before).toBeGreaterThan(0);
      for (const type of types) {
        expect(DOMAIN_EVENT_TYPES, type).toContain(type);
        expect(DOMAIN_EVENTS[type as "order.created"], type).toMatchObject({ domain, aggregate });
      }
    }
    const elsewhere = ["order.edited", "exception.overdue", "product.created", "product.deleted"];
    for (const type of DOMAIN_EVENT_TYPES) if (!elsewhere.includes(type)) expect(sql, type).toContain(`'${type}'`);
    for (const d of Object.values(DOMAIN_EVENTS)) expect(EVENT_DOMAINS).toContain(d.domain);
  });
  it("knows every reason for which the database keeps an event quiet", () => {
    for (const r of QUIET_REASONS) expect(sql).toContain(`'${r}'`);
  });
  it("reads what is sound, lets extra keys pass, and says where the rest is wrong without repeating it", () => {
    expect(eventProblem({ type: "order.status_changed", version: 1, payload: { to: "confirmed", later: 1 } })).toBeNull();
    expect(eventProblem({ type: "order.status_changed", version: 1, payload: { from: "x" } })).toBe("bad_payload to");
    expect(eventProblem({ type: "order.status_changed", version: 2, payload: { to: "confirmed" } })).toBe("unknown_version 2");
    expect(eventProblem({ type: "toString", version: 1, payload: {} })).toBe("unknown_type toString");
    expect(eventProblem({ type: "order.created", version: 1, payload: "01000000000" })).toBe("bad_payload (all)");
    expect(eventProblem({ type: "order.created", version: 1, payload: null })).toBe("bad_payload (all)");
  });
  it("every start that has to be told what to wait for is refused without it, also one added later", () => {
    for (const type of FLOW_TRIGGERS) {
      const spec = TRIGGER_EVENTS[type];
      const problems = (is?: string) => flowProblems({ nodes: [{ id: "t", kind: "trigger", config: { type, ...(is ? { is } : {}) } }, { id: "n", kind: "note", config: { text: "x" } }], edges: [{ from: "t", exit: "next", to: "n" }] } as FlowGraph).filter((p) => p.code === "trigger_status");
      if (spec?.mustChoose) expect(problems(), type).toHaveLength(1);
      if (spec?.values) { expect(problems("nonsense"), type).toHaveLength(1); expect(problems(spec.values[0]), type).toHaveLength(0); }
    }
  });
  it("every start of a flow has an event, or is one of the two that have none", () => {
    for (const t of FLOW_TRIGGERS) {
      if (t === "manual" || t === "order_waiting") expect(TRIGGER_EVENTS[t]).toBeNull();
      else expect(DOMAIN_EVENT_TYPES).toContain(TRIGGER_EVENTS[t]!.event);
    }
  });
  it("new starts and steps are checked like the others", () => {
    const g = (type: string, is: string | undefined, step: object): FlowGraph => readGraph({ nodes: [{ id: "t", kind: "trigger", config: { type, is } }, { id: "s", ...step }], edges: [{ from: "t", exit: "next", to: "s" }] })!;
    const codes = (x: FlowGraph) => flowProblems(x).map((p) => p.code);
    expect(codes(g("return_status", "dispositioned", { kind: "request_refund" }))).toEqual([]);
    expect(codes(g("return_status", undefined, { kind: "request_refund" }))).toEqual(["trigger_status"]);
    expect(codes(g("return_status", "rejected", { kind: "request_refund" }))).toEqual(["trigger_status"]);
    expect(codes(g("manual", undefined, { kind: "request_refund" }))).toEqual(["refund_by_hand"]);
    expect(codes(g("ticket_opened", "complaint", { kind: "open_ticket", config: { title: "x", ticketType: "nonsense" } }))).toEqual(["ticket_type"]);
    expect(codes(g("order_edited", undefined, { kind: "open_call" }))).toEqual([]);
  });
});
