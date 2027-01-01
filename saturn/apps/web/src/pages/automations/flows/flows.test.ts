import { exitsOf, DOMAIN_EVENT_TYPES, EVENT_DOMAINS, FLOW_CALL_RESULTS, FLOW_EDITS, FLOW_REFUND_STATES, FLOW_RETURN_STATES, FLOW_TICKET_STATES, QUIET_REASONS, TICKET_TYPES, FLOW_FIELDS, FLOW_PROBLEMS, FLOW_STEPS, FLOW_TRIGGERS, flowProblems, OPERATORS, WEEKDAYS, type FlowGraph } from "@saturn/contracts";
import { describe, expect, it } from "vitest";

import { translate } from "../../../lib/i18n";
import { addStep, connect, joinable, lostWith, nextOf, removeStep, sameGraph, setConfig } from "./edit-graph";
import { layoutFlow, NODE_H, NODE_W } from "./layout";
import { newConfig, TEMPLATE_KEYS, templateFlow } from "./templates";
import { rulesText, startText } from "./words";

const base: FlowGraph = { nodes: [{ id: "t", kind: "trigger", config: { type: "order_created" } }], edges: [] };

describe("ready-made flows", () => {
  it("are complete in both languages; only the offer has to be chosen", () => {
    for (const lang of ["ar", "en"] as const) for (const key of TEMPLATE_KEYS) {
      expect([key, flowProblems(templateFlow(key, lang)).map((p) => p.code)]).toEqual([key, key === "upsell" ? ["offer"] : []]);
    }
  });
});

describe("editing the drawing", () => {
  it("puts a step in between, and closes the gap when it is taken out", () => {
    const one = addStep(base, "t", "next", "wait", { minutes: 5 });
    const two = addStep(one.graph, "t", "next", "check_address");
    expect([nextOf(two.graph, "t", "next"), nextOf(two.graph, two.id, "complete")]).toEqual([two.id, one.id]);
    const back = removeStep(two.graph, two.id);
    expect(nextOf(back, "t", "next")).toBe(one.id);
    expect(removeStep(back, "t")).toBe(back);
  });
  it("says how many steps go with it, and drops the branch of an answer that is removed", () => {
    const q = addStep(base, "t", "next", "ask", newConfig("ask", "en"));
    const a = addStep(q.graph, q.id, "c1", "wait", { minutes: 5 });
    const b = addStep(a.graph, q.id, "c2", "wait", { minutes: 5 });
    expect(lostWith(b.graph, q.id)).toBe(1);
    const config = b.graph.nodes.find((n) => n.id === q.id)!.config;
    const fewer = setConfig(b.graph, q.id, { ...config, choices: config.choices!.slice(0, 1) });
    expect(fewer.nodes.map((n) => n.id)).toEqual(["t", q.id, a.id]);
  });
  it("sees no change when only the order of the settings differs", () => {
    const a: FlowGraph = { nodes: [{ id: "t", kind: "trigger", config: { type: "order_status", is: "confirmed" } }], edges: [] };
    const b: FlowGraph = { edges: [], nodes: [{ config: { is: "confirmed", type: "order_status" }, kind: "trigger", id: "t" }] };
    expect([sameGraph(a, b), sameGraph(a, { ...b, anyHour: true })]).toEqual([true, false]);
  });
  it("offers only steps that make no circle", () => {
    const c = addStep(base, "t", "next", "check_address");
    const w = addStep(c.graph, c.id, "complete", "wait", { minutes: 5 });
    expect(joinable(w.graph, w.id)).toEqual([]);
    expect(joinable(w.graph, c.id).map((n) => n.id)).toEqual([w.id]);
    expect(flowProblems(connect(w.graph, c.id, "incomplete", w.id))).toEqual([]);
  });
});

describe("arranging", () => {
  it("draws every step once, none on top of another", () => {
    for (const key of TEMPLATE_KEYS) {
      const graph = templateFlow(key, "en");
      const { nodes, exits, width } = layoutFlow(graph);
      expect(nodes.map((n) => n.node.id).sort()).toEqual(graph.nodes.map((n) => n.id).sort());
      expect(exits.length).toBe(graph.nodes.reduce((sum, n) => sum + exitsOf(n).length, 0));
      for (const a of nodes) {
        expect(a.x >= 0 && a.x + NODE_W <= width).toBe(true);
        for (const b of nodes) if (a !== b) expect(Math.abs(a.x - b.x) >= NODE_W || Math.abs(a.y - b.y) >= NODE_H).toBe(true);
      }
    }
  });
});

describe("words", () => {
  it("every start, step, field, comparison and choice has a name in both languages", () => {
    const keys = [...FLOW_TRIGGERS.map((x) => `fl.trigger.${x}`), ...FLOW_STEPS.flatMap((x) => [`fl.step.${x}`, `fl.step.${x}.hint`]), ...FLOW_FIELDS.map((f) => `fl.field.${f.key}`),
      ...Object.values(OPERATORS).flat().map((o) => `fl.op.${o}`), ...[...FLOW_CALL_RESULTS, "confirmed", "cancelled"].map((x) => `fl.call.${x}`), ...FLOW_PROBLEMS.map((x) => `reason.${x}`), ...WEEKDAYS.map((x) => `fl.day.${x}`),
      ...["trigger_minutes", "too_long"].map((x) => `fl.problem.${x}`), "fl.code.too_old", "fl.run.attention",
      ...DOMAIN_EVENT_TYPES.map((x) => `ev.type.${x}`), ...EVENT_DOMAINS.map((x) => `ev.domain.${x}`), ...QUIET_REASONS.map((x) => `ev.quiet.${x}`),
      ...FLOW_RETURN_STATES.map((x) => `fl.ret.${x}`), ...FLOW_REFUND_STATES.map((x) => `fl.refund.${x}`), ...FLOW_EDITS.map((x) => `fl.edit.${x}`), ...TICKET_TYPES.map((x) => `fl.ticket.${x}`), ...FLOW_TICKET_STATES.map((x) => `fl.ticketState.${x}`),
      ...["opened", "not_opened", "requested", "not_requested"].map((x) => `fl.exit.${x}`), "fl.problem.ticket_type", "fl.task.needs_agent", "fl.request.unknown", "fl.money.collected", "fl.problem.refund_by_hand",
      ...["not_read", "refused", "quiet", "no_order", "order_gone", "not_live", "before_live", "other_choice", "by_automation", "order_over", "order_old", "once", "too_old", "soon"].map((x) => `ev.why.${x}`),
      ...["order_gone", "order_not_waiting", "cancellation_waiting", "not_cod", "no_return", "refused_parcel", "exchange", "not_inspected", "inspection_needs_person", "amount_needs_person", "refunded_before", "money_not_in"].map((x) => `fl.no.${x}`)];
    for (const key of keys) for (const locale of ["ar", "en"] as const) expect(translate(locale, key), `${locale} ${key}`).not.toBe(key);
  });
  it("says groups in brackets, and what starts a flow", () => {
    const t = (key: string, p?: Record<string, string>) => translate("en", key, p);
    const r = (field: string, value: string) => ({ field, op: "eq", value });
    expect(rulesText("all", [r("payment", "cod")], [{ match: "any", rules: [r("weekday", "friday"), r("last_call", "busy")] }], t as never))
      .toBe("Payment is Cash on delivery and (Weekday is Friday or Last call's result is Busy)");
    expect([startText("call_result", "busy", t as never), startText("manual", null, t as never), startText("problem_opened", "INVALID_PHONE", t as never)])
      .toEqual(["A call ends with Busy", "A person starts it on the order", expect.stringContaining("A problem is opened ")]);
  });
  it("every way out, step and problem has a name", () => {
    const keys = [...TEMPLATE_KEYS.flatMap((k) => [`fl.tpl.${k}.title`, `fl.tpl.${k}.hint`]),
      ...TEMPLATE_KEYS.flatMap((k) => templateFlow(k, "en").nodes.flatMap((n) => [`fl.step.${n.kind}`, ...exitsOf(n).filter((e) => !/^c\d/.test(e) && e !== "next").map((e) => `fl.exit.${e}`)]))];
    for (const key of keys) for (const locale of ["ar", "en"] as const) expect(translate(locale, key)).not.toBe(key);
  });
});
