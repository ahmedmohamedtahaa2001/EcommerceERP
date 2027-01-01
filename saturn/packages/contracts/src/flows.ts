import type { DomainEventType } from "./domain-events";

/**
 * Automation flows: what a flow is made of and when it is sound. Pure; the
 * console draws from it and the API checks and runs by it, so both always
 * agree. A flow is one start and the steps after it, joined by named exits.
 */

export const FLOW_TRIGGERS = ["order_created", "order_status", "shipment_created", "shipment_status", "call_released", "return_requested",
  "order_waiting", "call_result", "payment_collected", "problem_opened", "manual",
  "order_edited", "call_opened", "call_assigned", "return_status", "refund_status", "payment_partial", "ticket_opened", "ticket_status", "customer_waiting"] as const;
export type FlowTrigger = (typeof FLOW_TRIGGERS)[number];

export const FLOW_STATUSES = ["draft", "published", "paused", "archived"] as const;
export type FlowStatus = (typeof FLOW_STATUSES)[number];

export const RUN_STATUSES = ["pending", "running", "waiting", "completed", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const FLOW_STEPS = [
  "message", "ask", "upsell", "notify_team",
  "set_status", "assign", "tag", "note", "issue", "ship", "open_call", "open_ticket", "request_refund", "hand_over",
  "check", "check_address", "wait",
] as const;
export type FlowStepKind = (typeof FLOW_STEPS)[number];

/** Steps that reach a customer; they keep to calling hours unless the flow says otherwise. */
export const CUSTOMER_STEPS: readonly FlowStepKind[] = ["message", "ask", "upsell"];

export const QUESTIONS = ["choices", "call_day", "cancel_reason", "address"] as const;
export type Question = (typeof QUESTIONS)[number];

export interface FlowChoice {
  id: string;
  title: string;
  /** What tapping it does to the order: it is the customer's own word. */
  means: "nothing" | "confirm" | "cancel";
}

export interface FlowRule {
  field: string;
  op: string;
  value: string;
}

/** Rules that count as one: "A and (B or C)". One level only; deeper is hard to read. */
export interface FlowRuleGroup {
  match: "all" | "any";
  rules: FlowRule[];
}

/** Only the settings its kind uses are kept. */
export interface FlowStepConfig {
  text?: string;
  channel?: "whatsapp" | "sms";
  /** open_ticket: what kind of question it is. */
  ticketType?: string;
  /** An approved WhatsApp template and its values, in Meta's order. */
  template?: string;
  params?: string[];
  imageUrl?: string;
  /** It sells something: only to who did not ask for no offers, and within the limit per customer. */
  marketing?: boolean;
  question?: Question;
  choices?: FlowChoice[];
  /** Wait: how long. Questions and offers: how long to wait for an answer. Start "stays in a state": for how long. */
  minutes?: number;
  offerId?: string;
  to?: string;
  userId?: string;
  add?: string[];
  remove?: string[];
  title?: string;
  hours?: number;
  match?: "all" | "any";
  rules?: FlowRule[];
  groups?: FlowRuleGroup[];
}

export interface FlowNode {
  id: string;
  kind: "trigger" | FlowStepKind;
  config: FlowStepConfig & TriggerConfig;
}

export interface TriggerConfig {
  type?: FlowTrigger;
  /** The order's or parcel's state, how the call ended, or the kind of problem; for new orders the sales channel. Empty: any. */
  is?: string;
  /** At most one run for an order, ever. */
  oncePerOrder?: boolean;
}

export interface FlowEdge {
  from: string;
  /** The exit it leaves by. */
  exit: string;
  to: string;
}

export interface FlowGraph {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** Customers are also written to outside calling hours. */
  anyHour?: boolean;
}

export const MAX_STEPS = 60;
/** Of a check, its groups included. */
export const MAX_RULES = 20;
export const MAX_GROUPS = 5;
export const MAX_TAG_RULES = 5;
/** Seven days: after that a waiting run ends by itself. */
export const MAX_WAIT_MINUTES = 10_080;
/** Thirty days: how long an order may stay in a state before a flow starts, and the most all waits of a flow add up to. */
export const MAX_FLOW_MINUTES = 43_200;
export const MAX_CHOICES = 10;

export const STATUS_TARGETS = ["confirmed", "on_hold", "cancelled"] as const;

export const FLOW_ORDER_STATES = [
  "pending", "validated", "on_hold", "confirmed", "allocated", "label_created", "shipped",
  "out_for_delivery", "delivered", "returned_to_sender", "cancelled", "closed",
] as const;
export const FLOW_SHIPMENT_STATES = [
  "label_created", "handed_to_carrier", "carrier_accepted", "in_transit", "arrived_hub", "out_for_delivery", "delivered",
  "delivery_exception", "returned_to_sender", "lost_claim_required", "cancelled",
] as const;

/** How a call by a person ended, when it did not settle the order. */
export const FLOW_CALL_RESULTS = ["no_answer", "busy", "switched_off", "call_back", "wrong_number", "changed"] as const;
/** Problems a flow can start from. Those that flows open themselves are left out, or they would wake each other. */
export const FLOW_PROBLEMS = [
  "INSUFFICIENT_STOCK", "PRODUCT_NOT_FOUND", "PRODUCT_NOT_ACTIVE", "ADDRESS_INCOMPLETE", "INVALID_PHONE", "DUPLICATE_SUSPECTED",
  "CONFIRMATION_CHANGE_REQUESTED", "PACKING_PROBLEM", "SHIPMENT_CREATE_UNCLEAR", "DELIVERY_EXCEPTION", "DELIVERY_ESCALATION", "SHIPMENT_LOST",
  "SHOPIFY_ITEMS_DIFFER", "SHOPIFY_ADDRESS_CHANGED", "SHOPIFY_PHONE_CHANGED",
] as const;
/** A return's states after "requested", in order. "dispositioned": every unit was inspected and decided on. */
export const FLOW_RETURN_STATES = ["approved", "label_issued", "in_transit_back", "received", "inspected", "dispositioned", "closed"] as const;
/** What SATURN knows about a refund. Approved does not say the money was paid back. */
export const FLOW_REFUND_STATES = ["pending_approval", "approved"] as const;
export const FLOW_EDITS = ["address", "items"] as const;
export const TICKET_TYPES = ["general", "complaint", "refund_request", "delivery_issue", "wismo", "question"] as const;
export const FLOW_TICKET_STATES = ["assigned", "pending", "waiting", "resolved", "closed"] as const;
export const WEEKDAYS = ["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"] as const;

/* ── What starts a flow, as events ─────────────────────────────────────── */

export interface TriggerEvent {
  event: DomainEventType;
  /** The key of the payload that `is` chooses by. Absent: there is nothing to choose, and a leftover setting is ignored. */
  choice?: string;
  /** What the choice can be; no other value starts anything. Absent: any. */
  values?: readonly string[];
  /** One of `values` has to be chosen. */
  mustChoose?: true;
  /** What else has to be in the payload. */
  only?: Readonly<Record<string, string>>;
  /** What an automation did itself does not start it, or a flow could answer itself for ever. */
  notByAutomation?: true;
}
/** Null: no event starts it. "Stays in a state" starts when a time is over, "manual" when a person says so. */
export const TRIGGER_EVENTS: Readonly<Record<FlowTrigger, TriggerEvent | null>> = {
  order_created: { event: "order.created", choice: "channel" },
  order_status: { event: "order.status_changed", choice: "to", mustChoose: true },
  order_edited: { event: "order.edited", choice: "what", values: FLOW_EDITS },
  shipment_created: { event: "shipment.created", choice: "carrier" },
  shipment_status: { event: "shipment.status_changed", choice: "to", mustChoose: true },
  call_released: { event: "call_task.released" },
  call_opened: { event: "call_task.created", notByAutomation: true },
  call_assigned: { event: "call_task.assigned", notByAutomation: true },
  // Only calls by people: an answer a flow asked for must not start the next flow.
  call_result: { event: "call.recorded", choice: "outcome", values: FLOW_CALL_RESULTS, only: { channel: "call" } },
  return_requested: { event: "return.requested" },
  return_status: { event: "return.status_changed", choice: "to", values: FLOW_RETURN_STATES, mustChoose: true, only: { kind: "customer" } },
  refund_status: { event: "refund.status_changed", choice: "to", values: FLOW_REFUND_STATES, mustChoose: true, notByAutomation: true },
  payment_collected: { event: "payment.collected" },
  payment_partial: { event: "payment.status_changed", only: { method: "cod", to: "partially_collected" } },
  problem_opened: { event: "problem.opened", choice: "reason" },
  ticket_opened: { event: "ticket.opened", choice: "type", notByAutomation: true },
  ticket_status: { event: "ticket.status_changed", choice: "to", values: FLOW_TICKET_STATES, mustChoose: true, notByAutomation: true },
  customer_waiting: { event: "conversation.waiting", only: { why: "message" }, notByAutomation: true },
  order_waiting: null,
  manual: null,
};

/* ── What a check can look at ─────────────────────────────────────────── */

export type FieldType = "number" | "text" | "yesno" | "choice";
export interface FlowField {
  key: string;
  group: "order" | "customer";
  type: FieldType;
  options?: readonly string[];
  /** It changes while the order does not, so only flows can look at it; tag rules follow changes of the order. */
  flowsOnly?: true;
}

const order = (key: string, type: FieldType, options?: readonly string[]): FlowField => ({ key, group: "order", type, ...(options ? { options } : {}) });
const live = (key: string, type: FieldType, options?: readonly string[]): FlowField => ({ ...order(key, type, options), flowsOnly: true });
const customer = (key: string): FlowField => ({ key, group: "customer", type: "number" });

export const FLOW_FIELDS: readonly FlowField[] = [
  order("status", "choice", FLOW_ORDER_STATES),
  order("order_number", "text"),
  order("channel", "text"),
  order("governorate", "text"),
  order("city", "text"),
  order("payment", "choice", ["cod", "prepaid"]),
  order("total", "number"),
  order("subtotal", "number"),
  order("discount", "number"),
  order("shipping_fee", "number"),
  order("pieces", "number"),
  order("products", "number"),
  order("skus", "text"),
  order("tags", "text"),
  order("address_complete", "yesno"),
  order("possible_duplicate", "yesno"),
  order("assigned", "yesno"),
  order("call_attempts", "number"),
  order("has_parcel", "yesno"),
  order("courier", "text"),
  order("shipment_status", "choice", FLOW_SHIPMENT_STATES),
  order("offer_accepted", "yesno"),
  live("order_age_hours", "number"),
  live("state_age_hours", "number"),
  live("hour", "number"),
  live("weekday", "choice", WEEKDAYS),
  live("last_call", "choice", [...FLOW_CALL_RESULTS, "confirmed", "cancelled"]),
  live("amount_due", "number"),
  live("collected", "yesno"),
  live("open_problems", "number"),
  customer("customer_orders"),
  customer("customer_delivered"),
  customer("customer_refused"),
  customer("customer_cancelled"),
  customer("customer_delivered_percent"),
  customer("customer_refused_percent"),
  customer("customer_cancelled_percent"),
  customer("customer_spent"),
];
const FIELD = new Map(FLOW_FIELDS.map((f) => [f.key, f]));
export const flowField = (key: string): FlowField | undefined => FIELD.get(key);

export const OPERATORS: Readonly<Record<FieldType, readonly string[]>> = {
  number: ["eq", "ne", "gt", "gte", "lt", "lte"],
  text: ["eq", "ne", "in", "not_in", "contains", "not_contains", "starts_with", "empty", "not_empty"],
  yesno: ["eq"],
  choice: ["eq", "ne", "in", "not_in"],
};
const NO_VALUE = new Set(["empty", "not_empty"]);
export const operatorNeedsValue = (op: string): boolean => !NO_VALUE.has(op);

/** A fact about the order now. Null: not known. Several (tags, SKUs) come as a list. */
export type FlowFact = string | number | boolean | null | readonly string[];
export type FlowFacts = Readonly<Record<string, FlowFact>>;

const norm = (v: unknown) => String(v).trim().toLowerCase();
const many = (v: string) => v.split(/[,،\n]/).map(norm).filter(Boolean);

/** Whether one rule holds. What is not known matches nothing except "empty". */
export function ruleHolds(rule: FlowRule, facts: FlowFacts): boolean {
  const field = FIELD.get(rule.field);
  if (!field || !OPERATORS[field.type].includes(rule.op)) return false;
  const fact = facts[rule.field] ?? null;
  const list = Array.isArray(fact) ? (fact as readonly string[]).map(norm) : fact === null || fact === "" ? [] : [norm(fact)];
  if (rule.op === "empty") return list.length === 0;
  if (rule.op === "not_empty") return list.length > 0;
  // A list that is empty is known: it carries no such value.
  if (fact === null) return false;
  if (field.type === "number") {
    const [a, b] = [Number(fact), Number(rule.value)];
    if (rule.value.trim() === "" || Number.isNaN(a) || Number.isNaN(b)) return false;
    return { eq: a === b, ne: a !== b, gt: a > b, gte: a >= b, lt: a < b, lte: a <= b }[rule.op] ?? false;
  }
  if (field.type === "yesno") return (fact === true) === (rule.value === "yes");
  const value = norm(rule.value);
  switch (rule.op) {
    case "eq": return list.includes(value);
    case "ne": return !list.includes(value);
    case "in": return many(rule.value).some((v) => list.includes(v));
    case "not_in": return !many(rule.value).some((v) => list.includes(v));
    case "contains": return list.some((v) => v.includes(value));
    case "not_contains": return !list.some((v) => v.includes(value));
    case "starts_with": return list.some((v) => v.startsWith(value));
    default: return false;
  }
}

/** Nothing to check holds nothing, for a check as for a group in it. */
export function rulesHold(match: "all" | "any", rules: readonly FlowRule[], facts: FlowFacts, groups: readonly FlowRuleGroup[] = []): boolean {
  const parts = [...rules.map((r) => ruleHolds(r, facts)), ...groups.map((g) => rulesHold(g.match, g.rules, facts))];
  return parts.length > 0 && (match === "any" ? parts.some(Boolean) : parts.every(Boolean));
}

export function ruleProblem(rule: FlowRule): string | null {
  const field = FIELD.get(rule.field);
  if (!field) return "rule_field";
  if (!OPERATORS[field.type].includes(rule.op)) return "rule_op";
  if (!operatorNeedsValue(rule.op)) return null;
  if (rule.value.trim() === "") return "rule_value";
  if (field.type === "number" && Number.isNaN(Number(rule.value))) return "rule_value";
  if (field.key === "hour" && !(Number.isInteger(Number(rule.value)) && Number(rule.value) >= 0 && Number(rule.value) <= 23)) return "rule_value";
  if (field.type === "yesno" && rule.value !== "yes" && rule.value !== "no") return "rule_value";
  if (field.type === "choice") {
    const given = rule.op === "in" || rule.op === "not_in" ? many(rule.value) : [norm(rule.value)];
    if (!given.every((v) => field.options!.includes(v))) return "rule_value";
  }
  return null;
}

/* ── Words in a message ───────────────────────────────────────────────── */

export const MESSAGE_WORDS = [
  "name", "first_name", "order", "amount", "tracking", "courier", "status", "city", "address", "items", "store", "today", "tomorrow",
] as const;
export type MessageWord = (typeof MESSAGE_WORDS)[number];
const WORD = new RegExp(`\\{(${MESSAGE_WORDS.join("|")})\\}`, "g");

export const fillWords = (text: string, words: Readonly<Partial<Record<MessageWord, string>>>): string =>
  text.replace(WORD, (_, w: MessageWord) => words[w]?.trim() || "—");

/* ── Exits ────────────────────────────────────────────────────────────── */

/** Whether an answer to this question changes the order or its calls. */
export const answerActs = (c: FlowStepConfig): boolean =>
  c.question === "call_day" || c.question === "cancel_reason" || (c.question === "choices" && (c.choices ?? []).some((x) => x.means !== "nothing"));

/** The ways out of a step, in the order they are drawn. */
export function exitsOf(node: Pick<FlowNode, "kind" | "config">): string[] {
  switch (node.kind) {
    case "message": case "notify_team": return ["sent", "failed"];
    case "ask":
      return [
        ...(node.config.question === "choices" ? (node.config.choices ?? []).map((c) => c.id) : ["answered"]),
        // The answer asks for something the order may no longer allow.
        ...(answerActs(node.config) ? ["not_updated"] : []), "no_response", "failed",
      ];
    case "upsell": return ["accepted", "rejected", "no_response", "not_eligible", "failed"];
    case "set_status": return ["updated", "not_updated"];
    case "assign": return ["assigned", "not_assigned"];
    case "ship": return ["created", "failed"];
    case "open_call": case "open_ticket": return ["opened", "not_opened"];
    case "request_refund": return ["requested", "not_requested"];
    case "hand_over": return ["handed_over", "not_handed_over"];
    case "check": return ["yes", "no"];
    case "check_address": return ["complete", "incomplete"];
    default: return ["next"];
  }
}

/* ── Is the flow sound? ───────────────────────────────────────────────── */

export interface FlowProblem {
  /** The step it is about; absent: the whole flow. */
  nodeId?: string;
  code: string;
}

const between = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const text = (v: unknown, max: number) => typeof v === "string" && v.trim() !== "" && v.length <= max;

function stepProblems(node: FlowNode): string[] {
  const c = node.config;
  const out: string[] = [];
  const words = () => { if (!text(c.text, 1000)) out.push("text"); };
  const template = () => { if (c.template && !/^[a-z0-9_]{1,512}$/.test(c.template)) out.push("template"); };
  switch (node.kind) {
    case "trigger":
      if (!c.type || !FLOW_TRIGGERS.includes(c.type)) out.push("trigger");
      if (c.type === "order_status" && !(FLOW_ORDER_STATES as readonly string[]).includes(c.is ?? "")) out.push("trigger_status");
      if (c.type === "shipment_status" && !(FLOW_SHIPMENT_STATES as readonly string[]).includes(c.is ?? "")) out.push("trigger_status");
      if (c.type === "order_waiting") {
        if (!(FLOW_ORDER_STATES as readonly string[]).includes(c.is ?? "")) out.push("trigger_status");
        if (!between(c.minutes, 5, MAX_FLOW_MINUTES)) out.push("trigger_minutes");
      }
      {
        // For every start, also one added later: what has to be chosen, and only from its own list.
        const spec = c.type ? TRIGGER_EVENTS[c.type] : null;
        if (spec && (c.is ? spec.values && !spec.values.includes(c.is) : spec.mustChoose) && !out.includes("trigger_status")) out.push("trigger_status");
      }
      if (c.type === "ticket_opened" && c.is && !(TICKET_TYPES as readonly string[]).includes(c.is)) out.push("trigger_status");
      if (c.type === "problem_opened" && c.is && !(FLOW_PROBLEMS as readonly string[]).includes(c.is)) out.push("trigger_status");
      break;
    case "message":
      words(); template();
      if (c.imageUrl && !/^https:\/\/\S+$/.test(c.imageUrl)) out.push("image");
      if (c.channel === "sms" && (c.template || c.imageUrl)) out.push("sms_plain");
      // An approved template brings its own picture.
      if (c.channel !== "sms" && c.template && c.imageUrl) out.push("template_image");
      break;
    case "ask": {
      words(); template();
      if (!c.question || !QUESTIONS.includes(c.question)) out.push("question");
      if (!between(c.minutes, 5, MAX_WAIT_MINUTES)) out.push("minutes");
      if (c.question === "choices") {
        const choices = c.choices ?? [];
        const titles = choices.map((x) => norm(x.title));
        if (choices.length < 1 || choices.length > MAX_CHOICES || choices.some((x) => !text(x.title, 24) || !/^c[0-9]{1,3}$/.test(x.id))
            || new Set(titles).size !== titles.length || new Set(choices.map((x) => x.id)).size !== choices.length) out.push("choices");
        // WhatsApp shows up to three answers as buttons, with shorter words.
        else if (choices.length <= 3 && choices.some((x) => x.title.trim().length > 20)) out.push("choices_long");
        if (c.template && choices.length > 3) out.push("template_choices");
      } else if (c.template && c.question !== "address") out.push("template_question");
      break;
    }
    case "upsell":
      if (!c.offerId) out.push("offer");
      if (!between(c.minutes, 5, MAX_WAIT_MINUTES)) out.push("minutes");
      break;
    case "notify_team": case "note": words(); break;
    case "set_status":
      if (!(STATUS_TARGETS as readonly string[]).includes(c.to ?? "")) out.push("target");
      break;
    case "tag":
      if ((c.add ?? []).length + (c.remove ?? []).length === 0 || (c.add ?? []).some((t) => (c.remove ?? []).includes(t))) out.push("tags");
      break;
    case "issue":
      if (!text(c.title, 120)) out.push("title");
      if (!between(c.hours, 1, 168)) out.push("hours");
      break;
    case "open_ticket":
      if (!text(c.title, 120)) out.push("title");
      if (!(TICKET_TYPES as readonly string[]).includes(c.ticketType ?? "")) out.push("ticket_type");
      break;
    case "hand_over": if (c.text && !text(c.text, 1000)) out.push("text"); break;
    case "wait": if (!between(c.minutes, 1, MAX_WAIT_MINUTES)) out.push("minutes"); break;
    case "check": {
      const groups = c.groups ?? [];
      const rules = [...(c.rules ?? []), ...groups.flatMap((g) => g.rules)];
      if (rules.length < 1 || rules.length > MAX_RULES || groups.length > MAX_GROUPS || groups.some((g) => g.rules.length === 0)) out.push("rules");
      else if (rules.some((r) => ruleProblem(r) !== null)) out.push("rule");
      break;
    }
    default: break;
  }
  return out;
}

/** The steps of a circle, in order, or null. */
export function findCircle(graph: FlowGraph): string[] | null {
  const next = new Map<string, string[]>();
  for (const e of graph.edges) next.set(e.from, [...(next.get(e.from) ?? []), e.to]);
  const state = new Map<string, 1 | 2>();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id];
    state.set(id, 1);
    path.push(id);
    for (const to of next.get(id) ?? []) {
      const found = visit(to);
      if (found) return found;
    }
    path.pop();
    state.set(id, 2);
    return null;
  };
  for (const n of graph.nodes) {
    const found = visit(n.id);
    if (found) return found;
  }
  return null;
}

/** The most minutes the waits on one way through can add up to. Only for a drawing without a circle. */
function longestWait(graph: FlowGraph): number {
  const known = new Map<string, number>();
  const from = (id: string): number => {
    const seen = known.get(id);
    if (seen !== undefined) return seen;
    const node = graph.nodes.find((n) => n.id === id);
    const own = node && (node.kind === "wait" || node.kind === "ask" || node.kind === "upsell") ? node.config.minutes ?? 0 : 0;
    const total = own + Math.max(0, ...graph.edges.filter((e) => e.from === id).map((e) => from(e.to)));
    known.set(id, total);
    return total;
  };
  return Math.max(0, ...graph.nodes.filter((n) => n.kind === "trigger").map((n) => from(n.id)));
}

/** Everything that stops this flow from being published. A draft may have problems. */
export function flowProblems(graph: FlowGraph): FlowProblem[] {
  const out: FlowProblem[] = [];
  const ids = new Set(graph.nodes.map((n) => n.id));
  const start = graph.nodes.filter((n) => n.kind === "trigger");
  if (start.length !== 1) out.push({ code: "one_trigger" });
  if (graph.nodes.length < 2) out.push({ code: "two_steps" });
  if (graph.nodes.length > MAX_STEPS) out.push({ code: "too_many" });
  if (ids.size !== graph.nodes.length) out.push({ code: "broken" });
  // Whoever starts it by hand could approve what it asked for: they ask on the returns page, under their own name.
  if (start[0]?.config.type === "manual") for (const n of graph.nodes) if (n.kind === "request_refund") out.push({ nodeId: n.id, code: "refund_by_hand" });
  const left = new Set<string>();
  for (const e of graph.edges) {
    const from = graph.nodes.find((n) => n.id === e.from);
    const key = `${e.from} ${e.exit}`;
    if (!from || !ids.has(e.to) || left.has(key) || !exitsOf(from).includes(e.exit) || graph.nodes.find((n) => n.id === e.to)?.kind === "trigger") out.push({ code: "broken", nodeId: e.from });
    left.add(key);
  }
  if (findCircle(graph)) out.push({ code: "circle" });
  else if (longestWait(graph) > MAX_FLOW_MINUTES) out.push({ code: "too_long" });
  const reached = new Set(start.map((n) => n.id));
  for (const id of reached) for (const e of graph.edges) if (e.from === id) reached.add(e.to);
  for (const n of graph.nodes) {
    for (const code of stepProblems(n)) out.push({ nodeId: n.id, code });
    if (start.length === 1 && !reached.has(n.id)) out.push({ nodeId: n.id, code: "unreachable" });
  }
  return out;
}

/** A question whose answer may confirm or cancel: the usual confirmation message then stays out of the way. */
export const asksForConfirmation = (graph: FlowGraph): boolean =>
  graph.nodes.some((n) => n.kind === "ask" && n.config.question === "choices" && (n.config.choices ?? []).some((c) => c.means === "confirm"));

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const strs = (v: unknown, max: number, len: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max).map((x) => x.slice(0, len)) : undefined);
// One more than allowed is kept, so that too many are refused and not silently shortened.
const rulesOf = (v: unknown): FlowRule[] => (Array.isArray(v) ? (v as Record<string, unknown>[]).slice(0, MAX_RULES + 1).map((x) => ({
  field: str(x?.field, 40) ?? "", op: str(x?.op, 20) ?? "", value: str(x?.value, 500) ?? "" })) : []);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);

/** Reads a flow from outside: known settings only, bounded sizes. Null when it is not a flow at all. */
export function readGraph(input: unknown): FlowGraph | null {
  const raw = input as { nodes?: unknown; edges?: unknown; anyHour?: unknown } | null;
  if (!raw || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges) || raw.nodes.length > MAX_STEPS || raw.edges.length > 300) return null;
  const nodes: FlowNode[] = [];
  for (const n of raw.nodes as { id?: unknown; kind?: unknown; config?: unknown }[]) {
    if (typeof n?.id !== "string" || !/^[a-z0-9_-]{1,40}$/i.test(n.id)) return null;
    if (n.kind !== "trigger" && !(FLOW_STEPS as readonly unknown[]).includes(n.kind)) return null;
    const c = (n.config ?? {}) as Record<string, unknown>;
    const all: Record<string, unknown> = {
      type: str(c.type, 40), is: str(c.is, 40), oncePerOrder: c.oncePerOrder === undefined ? undefined : c.oncePerOrder === true,
      text: str(c.text, 1000), channel: c.channel === "sms" ? "sms" : c.channel === "whatsapp" ? "whatsapp" : undefined,
      template: str(c.template, 512)?.trim() || undefined, params: strs(c.params, 10, 200), imageUrl: str(c.imageUrl, 1000)?.trim() || undefined, marketing: c.marketing === true ? true : undefined,
      question: str(c.question, 20), minutes: num(c.minutes), offerId: str(c.offerId, 40), to: str(c.to, 20), userId: str(c.userId, 40) || undefined,
      add: strs(c.add, 20, 40), remove: strs(c.remove, 20, 40), title: str(c.title, 120), hours: num(c.hours), ticketType: str(c.ticketType, 40),
      match: c.match === "any" ? "any" : c.match === "all" ? "all" : undefined,
      choices: Array.isArray(c.choices) ? (c.choices as Record<string, unknown>[]).slice(0, MAX_CHOICES).map((x) => ({
        id: str(x?.id, 10) ?? "", title: str(x?.title, 60) ?? "", means: x?.means === "confirm" || x?.means === "cancel" ? x.means : "nothing" })) : undefined,
      rules: Array.isArray(c.rules) ? rulesOf(c.rules) : undefined,
      // One more than allowed is kept, so that a flow with too many is refused instead of quietly shortened.
      groups: Array.isArray(c.groups) && c.groups.length > 0 ? (c.groups as Record<string, unknown>[]).slice(0, MAX_GROUPS + 1).map((g) => ({
        match: g?.match === "any" ? "any" as const : "all" as const, rules: rulesOf(g?.rules) })) : undefined,
    };
    const config = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as FlowNode["config"];
    nodes.push({ id: n.id, kind: n.kind as FlowNode["kind"], config });
  }
  const edges: FlowEdge[] = [];
  for (const e of raw.edges as Record<string, unknown>[]) {
    if (typeof e?.from !== "string" || typeof e.exit !== "string" || typeof e.to !== "string") return null;
    edges.push({ from: e.from.slice(0, 40), exit: e.exit.slice(0, 40), to: e.to.slice(0, 40) });
  }
  return { nodes, edges, ...(raw.anyHour === true ? { anyHour: true } : {}) };
}
