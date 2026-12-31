import { asksForConfirmation, exitsOf, findCircle, FLOW_CALL_RESULTS, flowProblems, OPERATORS, readGraph, ruleHolds, ruleProblem, rulesHold, type FlowEdge, type FlowFact, type FlowGraph, type FlowNode } from "@saturn/contracts";
import { CALL_RESULTS } from "@saturn/domain";
import { describe, expect, it } from "vitest";

import { previewFlow, SAMPLE_ORDER } from "../src/contexts/automation/flows/preview";
import { tagsWanted } from "../src/contexts/automation/flows/tag-rules";

const start: FlowNode = { id: "t", kind: "trigger", config: { type: "order_status", is: "validated" } };
const wait = (id: string, minutes = 10): FlowNode => ({ id, kind: "wait", config: { minutes } });
const flow = (nodes: FlowNode[], edges: [string, string, string][]): FlowGraph => ({ nodes, edges: edges.map(([from, exit, to]): FlowEdge => ({ from, exit, to })) });
const codes = (g: FlowGraph) => flowProblems(g).map((p) => p.code);

describe("a flow's drawing", () => {
  it("needs one start, two steps, no circle and nothing left hanging", () => {
    expect(codes(flow([start, wait("a")], [["t", "next", "a"]]))).toEqual([]);
    expect(codes(flow([start], []))).toEqual(["two_steps"]);
    expect(codes(flow([wait("a"), wait("b")], [["a", "next", "b"]]))).toEqual(["one_trigger"]);
    expect(codes(flow([start, wait("a"), wait("b")], [["t", "next", "a"]]))).toEqual(["unreachable"]);
    const circle = flow([start, wait("a"), wait("b")], [["t", "next", "a"], ["a", "next", "b"], ["b", "next", "a"]]);
    expect(codes(circle)).toEqual(["circle"]);
    expect(findCircle(circle)).toEqual(["a", "b", "a"]);
  });
  it("two ways may meet again in one step", () => {
    const check: FlowNode = { id: "c", kind: "check_address", config: {} };
    expect(codes(flow([start, check, wait("a")], [["t", "next", "c"], ["c", "complete", "a"], ["c", "incomplete", "a"]]))).toEqual([]);
  });
  it("refuses an exit the step does not have, and one exit used twice", () => {
    expect(codes(flow([start, wait("a")], [["t", "yes", "a"]]))).toContain("broken");
    expect(codes(flow([start, wait("a"), wait("b")], [["t", "next", "a"], ["t", "next", "b"]]))).toContain("broken");
  });
  it("keeps to WhatsApp's limits for answers", () => {
    const ask = (titles: string[]): FlowNode => ({ id: "q", kind: "ask", config: { text: "?", question: "choices", minutes: 60, choices: titles.map((title, i) => ({ id: `c${i}`, title, means: "nothing" })) } });
    const of = (titles: string[]) => codes(flow([start, ask(titles)], [["t", "next", "q"]]));
    expect(of(["Yes", "No"])).toEqual([]);
    expect(of(["A word of 21 letters!", "No"])).toEqual(["choices_long"]);
    expect(of(["A word of 21 letters!", "b", "c", "d"])).toEqual([]);
    expect(of(["same", "Same "])).toEqual(["choices"]);
    expect(of([])).toEqual(["choices"]);
  });
  it("an answer that changes the order also has a way out for 'not possible'", () => {
    const q = { kind: "ask" as const, config: { question: "choices" as const, choices: [{ id: "c1", title: "Yes", means: "confirm" as const }] } };
    expect(exitsOf(q)).toEqual(["c1", "not_updated", "no_response", "failed"]);
    expect(asksForConfirmation(flow([{ id: "q", ...q }], []))).toBe(true);
  });
  it("the new starts need what they start from", () => {
    const of = (config: FlowNode["config"]) => codes(flow([{ id: "t", kind: "trigger", config }, wait("a")], [["t", "next", "a"]]));
    expect(of({ type: "order_waiting", is: "validated", minutes: 1440 })).toEqual([]);
    expect(of({ type: "order_waiting" })).toEqual(["trigger_status", "trigger_minutes"]);
    expect([of({ type: "order_waiting", is: "validated", minutes: 4 }), of({ type: "order_waiting", is: "validated", minutes: 43_201 })]).toEqual([["trigger_minutes"], ["trigger_minutes"]]);
    expect([of({ type: "call_result" }), of({ type: "call_result", is: "busy" }), of({ type: "call_result", is: "confirmed" })]).toEqual([[], [], ["trigger_status"]]);
    expect([of({ type: "problem_opened" }), of({ type: "problem_opened", is: "INVALID_PHONE" }), of({ type: "problem_opened", is: "FLOW_ISSUE" })]).toEqual([[], [], ["trigger_status"]]);
    expect([of({ type: "manual" }), of({ type: "payment_collected" })]).toEqual([[], []]);
    expect(FLOW_CALL_RESULTS.every((r) => (CALL_RESULTS as readonly string[]).includes(r))).toBe(true);
  });
  it("all waits on one way through may add up to 30 days, not more", () => {
    const week = (id: string) => wait(id, 10_080);
    const chain = (n: number) => { const nodes = Array.from({ length: n }, (_, i) => week(`w${i}`)); return flow([start, ...nodes], [["t", "next", "w0"], ...nodes.slice(1).map((x, i): [string, string, string] => [`w${i}`, "next", x.id])]); };
    expect([codes(chain(4)), codes(chain(5))]).toEqual([[], ["too_long"]]);
    // Two ways side by side don't add up.
    const c: FlowNode = { id: "c", kind: "check_address", config: {} };
    expect(codes(flow([start, c, week("a"), week("b"), week("d"), week("e"), week("f"), week("g")], [["t", "next", "c"], ["c", "complete", "a"], ["a", "next", "b"], ["b", "next", "d"], ["c", "incomplete", "e"], ["e", "next", "f"], ["f", "next", "g"]]))).toEqual([]);
  });
  it("reads only known settings, and refuses what is no flow", () => {
    const g = readGraph({ nodes: [{ id: "t", kind: "trigger", config: { type: "order_created", evil: 1, text: "x".repeat(5000) } }], edges: [], more: 1 });
    expect(g).toEqual({ nodes: [{ id: "t", kind: "trigger", config: { type: "order_created", text: "x".repeat(1000) } }], edges: [] });
    for (const junk of [null, {}, { nodes: [{ id: "a", kind: "shell" }], edges: [] }, { nodes: [{ id: "<b>", kind: "wait" }], edges: [] }]) expect(readGraph(junk)).toBeNull();
  });
});

describe("conditions", () => {
  const facts = { total: 850, city: "Nasr City", tags: ["VIP", "New"], customer_refused_percent: null, address_complete: true, status: "validated" };
  const holds = (field: string, op: string, value = "") => ruleHolds({ field, op, value }, facts);
  it("compares numbers, words, lists and yes or no", () => {
    expect([holds("total", "gte", "850"), holds("total", "gt", "850"), holds("total", "lt", "abc")]).toEqual([true, false, false]);
    expect([holds("city", "contains", "nasr"), holds("city", "in", "Giza, nasr city"), holds("city", "starts_with", "city")]).toEqual([true, true, false]);
    expect([holds("tags", "eq", "vip"), holds("tags", "ne", "vip"), holds("tags", "not_in", "a,b")]).toEqual([true, false, true]);
    expect([holds("address_complete", "eq", "yes"), holds("address_complete", "eq", "no")]).toEqual([true, false]);
  });
  it("every operator of every kind of field gives an answer, and none for what is missing except 'empty'", () => {
    const known: Record<string, FlowFact> = { number: 5, text: "abc", yesno: true, choice: "confirmed" };
    const right: Record<string, Record<string, string>> = {
      number: { eq: "5", ne: "4", gt: "4", gte: "5", lt: "6", lte: "5" },
      text: { eq: "ABC", ne: "x", in: "x, abc", not_in: "x، y", contains: "b", not_contains: "z", starts_with: "a", not_empty: "" },
      yesno: { eq: "yes" }, choice: { eq: "confirmed", ne: "shipped", in: "shipped,confirmed", not_in: "shipped" },
    };
    const field = { number: "total", text: "city", yesno: "collected", choice: "status" } as const;
    for (const type of ["number", "text", "yesno", "choice"] as const) for (const op of OPERATORS[type]) {
      const rule = { field: field[type], op, value: right[type]![op] ?? "" };
      expect([type, op, ruleHolds(rule, { [field[type]]: known[type]! })]).toEqual([type, op, op !== "empty"]);
      expect([type, op, ruleHolds(rule, { [field[type]]: null }), ruleHolds(rule, {})]).toEqual([type, op, op === "empty", op === "empty"]);
    }
    // Never an operator of another kind, a field nobody knows, or something that looks like code.
    for (const [f, op, value] of [["total", "contains", "8"], ["nope", "eq", "1"], ["__proto__", "eq", "x"], ["total", "constructor", "1"], ["total", "eq", "850; drop table orders"]] as const) expect(holds(f, op, value)).toBe(false);
  });
  it("a group counts as one rule, an empty one holds nothing, and too many or too deep are refused", () => {
    const total = (value: string) => ({ field: "total", op: "gte", value });
    const g = (match: "all" | "any", ...rules: ReturnType<typeof total>[]) => ({ match, rules });
    expect(rulesHold("all", [total("1")], facts, [g("any", total("9999"), total("2"))])).toBe(true);
    expect(rulesHold("all", [total("1")], facts, [g("all", total("9999"), total("2"))])).toBe(false);
    expect(rulesHold("any", [total("9999")], facts, [g("all", total("1"), total("2"))])).toBe(true);
    expect([rulesHold("all", [], facts), rulesHold("any", [], facts, []), rulesHold("all", [], facts, [g("all")]), rulesHold("all", [], facts, [g("any", total("1"))])]).toEqual([false, false, false, true]);
    const check = (config: FlowNode["config"]) => codes(readGraph(flow([start, { id: "c", kind: "check", config }], [["t", "next", "c"]]))!);
    expect(check({ rules: [], groups: [g("any", total("1"))] })).toEqual([]);
    expect(check({ rules: [total("1")], groups: [g("any")] })).toEqual(["rules"]);
    expect(check({ rules: [total("1")], groups: Array.from({ length: 6 }, () => g("any", total("1"))) })).toEqual(["rules"]);
    expect(check({ rules: Array.from({ length: 15 }, () => total("1")), groups: [g("any", ...Array.from({ length: 6 }, () => total("1")))] })).toEqual(["rules"]);
    expect(check({ rules: [total("1")], groups: [g("any", total("abc"))] })).toEqual(["rule"]);
    // Not shortened in silence: a "match all" with a rule less would let more through.
    expect(check({ rules: Array.from({ length: 21 }, () => total("1")) })).toEqual(["rules"]);
    // A group inside a group is not read at all.
    expect(readGraph(flow([{ id: "c", kind: "check", config: { groups: [{ match: "any", rules: [total("1")], groups: [g("all", total("1"))] } as never] } }], []))!.nodes[0]!.config.groups).toEqual([g("any", total("1"))]);
  });
  it("what is not known matches nothing: a new customer is not one who refuses 0%", () => {
    for (const op of ["eq", "ne", "lt", "gte"]) expect(holds("customer_refused_percent", op, "0")).toBe(false);
  });
  it("all or any; no conditions match nothing", () => {
    const rules = [{ field: "total", op: "gt", value: "1" }, { field: "total", op: "gt", value: "9999" }];
    expect([rulesHold("all", rules, facts), rulesHold("any", rules, facts), rulesHold("all", [], facts)]).toEqual([false, true, false]);
  });
  it("says what is wrong with a condition", () => {
    expect(ruleProblem({ field: "total", op: "contains", value: "1" })).toBe("rule_op");
    expect(ruleProblem({ field: "status", op: "in", value: "shipped, lost" })).toBe("rule_value");
    expect(ruleProblem({ field: "city", op: "empty", value: "" })).toBeNull();
    expect(["0", "23", "24", "-1", "9.5"].map((value) => ruleProblem({ field: "hour", op: "gte", value }))).toEqual([null, null, "rule_value", "rule_value", "rule_value"]);
  });
});

describe("tag rules", () => {
  const rule = (tagId: string, priority: number, value: string) => ({ tagId, priority, match: "all" as const, rules: [{ field: "total", op: "gt", value }] });
  it("many tags, or only the most important", () => {
    const rules = [rule("big", 1, "500"), rule("huge", 5, "800"), rule("giant", 9, "5000")];
    expect(tagsWanted(rules, "many", { total: 850 })).toEqual(["big", "huge"]);
    expect(tagsWanted(rules, "one", { total: 850 })).toEqual(["huge"]);
    expect(tagsWanted(rules, "one", { total: 1 })).toEqual([]);
  });
});

describe("preview", () => {
  it("follows the order's facts, and the chosen answers", () => {
    const g = flow([start, { id: "c", kind: "check", config: { match: "all", rules: [{ field: "total", op: "gt", value: "500" }] } },
      { id: "m", kind: "message", config: { text: "Order {order}: {amount}" } }, wait("a")],
    [["t", "next", "c"], ["c", "yes", "m"], ["m", "failed", "a"]]);
    const now = new Date("2027-01-04T10:00:00Z");
    expect(previewFlow(g, SAMPLE_ORDER, {}, now).map((s) => `${s.nodeId}:${s.exit}`)).toEqual(["t:next", "c:yes", "m:sent"]);
    // A check is what it is: it can't be chosen.
    const steps = previewFlow(g, SAMPLE_ORDER, { c: "no", m: "failed" }, now);
    expect(steps.map((s) => s.nodeId)).toEqual(["t", "c", "m", "a"]);
    expect(steps[2]!.text).toBe("Order 1001: 850 EGP");
  });
});
