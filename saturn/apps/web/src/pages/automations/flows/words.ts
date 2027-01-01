import { FLOW_CALL_RESULTS, FLOW_EDITS, FLOW_REFUND_STATES, FLOW_RETURN_STATES, FLOW_TICKET_STATES, TICKET_TYPES, TRIGGER_EVENTS, FLOW_ORDER_STATES, FLOW_SHIPMENT_STATES, flowField, operatorNeedsValue, type FlowNode, type FlowRule, type FlowRuleGroup } from "@saturn/contracts";

import type { Hue } from "../../../components/ui";
import { formatNumber } from "../../../lib/format";

type T = (key: string, params?: Record<string, string | number>) => string;

/** Each family of steps has its colour, on the canvas and in the list. */
export const STEP_HUE: Record<FlowNode["kind"], Hue> = {
  trigger: "violet",
  message: "green", ask: "green", upsell: "green", notify_team: "teal",
  set_status: "blue", assign: "blue", tag: "blue", note: "blue", issue: "rose", open_call: "blue", open_ticket: "rose", hand_over: "teal", request_refund: "amber", ship: "blue",
  check: "amber", check_address: "amber", wait: "teal",
};
export const STEP_GROUPS: { key: string; kinds: Exclude<FlowNode["kind"], "trigger">[] }[] = [
  { key: "customer", kinds: ["message", "ask", "upsell"] },
  { key: "order", kinds: ["set_status", "assign", "tag", "note", "issue", "open_call", "open_ticket", "request_refund", "ship"] },
  { key: "team", kinds: ["notify_team", "hand_over"] },
  { key: "logic", kinds: ["check", "check_address", "wait"] },
];

export function minutesText(minutes: number | undefined, t: T): string {
  if (!minutes) return "—";
  if (minutes % 1440 === 0) return t("fl.time.days", { n: formatNumber(minutes / 1440) });
  if (minutes % 60 === 0) return t("fl.time.hours", { n: formatNumber(minutes / 60) });
  return t("fl.time.minutes", { n: formatNumber(minutes) });
}

export const stateText = (state: string | undefined, t: T): string =>
  (FLOW_ORDER_STATES as readonly string[]).includes(state ?? "") ? t(`orderStatus.${state}`) : state ?? "";
export const parcelText = (state: string | undefined, t: T): string =>
  (FLOW_SHIPMENT_STATES as readonly string[]).includes(state ?? "") ? t(`fl.parcel.${state}`) : state ?? "";

const known = (list: readonly string[], kind: string, value: string, t: T): string => (list.includes(value) ? t(`fl.${kind}.${value}`) : value);

/** What the start is about: a state, how a call ended, a kind of problem, a channel. Empty: any. */
export function startValue(trigger: string, is: string | null | undefined, t: T): string {
  if (!is) return "";
  switch (trigger) {
    case "order_status": case "order_waiting": return stateText(is, t);
    case "shipment_status": return parcelText(is, t);
    case "call_result": return (FLOW_CALL_RESULTS as readonly string[]).includes(is) ? t(`fl.call.${is}`) : is;
    case "problem_opened": return t(`reason.${is}`);
    case "order_edited": return known(FLOW_EDITS, "edit", is, t);
    case "return_status": return known(FLOW_RETURN_STATES, "ret", is, t);
    case "refund_status": return known(FLOW_REFUND_STATES, "refund", is, t);
    case "ticket_opened": return known(TICKET_TYPES, "ticket", is, t);
    case "ticket_status": return known(FLOW_TICKET_STATES, "ticketState", is, t);
    case "order_created": case "shipment_created": return is;
    default: return "";
  }
}
/** "The order becomes Confirmed". */
export const startText = (trigger: string, is: string | null, t: T): string => [t(`fl.trigger.${trigger}`), startValue(trigger, is, t)].filter(Boolean).join(" ");

export function optionText(field: string, value: string, t: T): string {
  if (field === "status") return stateText(value, t);
  if (field === "shipment_status") return parcelText(value, t);
  if (field === "payment") return t(`fl.pay.${value}`);
  if (field === "weekday") return t(`fl.day.${value}`);
  if (field === "last_call") return t(`fl.call.${value}`);
  return value;
}

/** "Total at least 500 and (Payment prepaid or VIP)". */
export function rulesText(match: "all" | "any" | undefined, rules: readonly FlowRule[] | undefined, groups: readonly FlowRuleGroup[] | undefined, t: T): string {
  const join = (m: "all" | "any" | undefined, parts: string[]) => parts.join(` ${t(m === "any" ? "fl.or" : "fl.and")} `);
  return join(match, [...(rules ?? []).map((r) => ruleText(r, t)), ...(groups ?? []).filter((g) => g.rules.length > 0).map((g) => `(${join(g.match, g.rules.map((r) => ruleText(r, t)))})`)]);
}

export function ruleText(rule: FlowRule, t: T): string {
  const field = flowField(rule.field);
  if (!field) return "—";
  const name = t(`fl.field.${rule.field}`);
  if (field.type === "yesno") return `${name}: ${t(rule.value === "no" ? "fl.no" : "fl.yes")}`;
  const value = operatorNeedsValue(rule.op) ? rule.value.split(",").map((v) => optionText(rule.field, v.trim(), t)).join("، ") : "";
  return `${name} ${t(`fl.op.${rule.op}`)} ${value}`.trim();
}

/** A way out in the reader's words. The answers to a question are the owner's own words. */
export const exitText = (node: FlowNode, exit: string, t: T): string =>
  (node.kind === "ask" ? node.config.choices?.find((c) => c.id === exit)?.title : undefined) ?? t(`fl.exit.${exit}`);

export interface Names { tags: Map<string, string>; offers: Map<string, string>; people: Map<string, string> }

/** One line under the step's name: what it is set to do. */
export function summary(node: FlowNode, t: T, names: Names): string {
  const c = node.config;
  switch (node.kind) {
    case "trigger": {
      if (!c.type) return t("fl.sum.choose");
      const what = t(`fl.trigger.${c.type}`);
      const is = startValue(c.type, c.is, t);
      if (c.type === "order_waiting") return `${what}: ${is || t("fl.sum.choose")} · ${minutesText(c.minutes, t)}`;
      if (c.type && TRIGGER_EVENTS[c.type]?.mustChoose) return `${what}: ${is || t("fl.sum.choose")}`;
      return is ? `${what}: ${is}` : what;
    }
    case "message": case "ask": case "notify_team": case "note": return c.text?.trim() || t("fl.sum.write");
    case "upsell": return (c.offerId && names.offers.get(c.offerId)) || t("fl.sum.choose");
    case "set_status": return stateText(c.to, t);
    case "assign": return c.userId ? names.people.get(c.userId) ?? "—" : t("fl.assign.least");
    case "tag": {
      const list = (ids: string[] | undefined, sign: string) => (ids ?? []).map((id) => `${sign} ${names.tags.get(id) ?? "—"}`);
      return [...list(c.add, "+"), ...list(c.remove, "−")].join("، ") || t("fl.sum.choose");
    }
    case "issue": return c.title?.trim() || t("fl.sum.write");
    case "ship": return t("fl.sum.ship");
    case "open_call": return t("fl.sum.call");
    case "open_ticket": return c.title?.trim() || t("fl.sum.write");
    case "request_refund": return t("fl.sum.refund");
    case "hand_over": return c.userId ? names.people.get(c.userId) ?? "—" : t("fl.sum.handOver");
    case "check": return rulesText(c.match, c.rules, c.groups, t) || t("fl.sum.choose");
    case "check_address": return t("fl.sum.address");
    case "wait": return minutesText(c.minutes, t);
  }
}

/** What an event says, in one line: "Confirmed", "Delivery issue". Codes we have no words for are shown as they are. */
export function eventValue(type: string, payload: Record<string, unknown>, t: T): string {
  const v = (key: string): string => (typeof payload[key] === "string" ? payload[key] : "");
  switch (type) {
    case "order.created": return v("channel");
    case "order.status_changed": return stateText(v("to"), t);
    case "order.edited": return known(FLOW_EDITS, "edit", v("what"), t);
    case "call.recorded": return known([...FLOW_CALL_RESULTS, "confirmed", "cancelled"], "call", v("outcome"), t);
    case "shipment.status_changed": return parcelText(v("to"), t);
    case "shipment.created": return v("carrier");
    case "return.status_changed": return known(FLOW_RETURN_STATES, "ret", v("to"), t);
    case "refund.status_changed": return known(FLOW_REFUND_STATES, "refund", v("to"), t);
    case "call_task.status_changed": return known(["pending", "needs_agent", "resolved"], "task", v("to"), t);
    case "shipment.request_changed": return known(["pending", "succeeded", "failed", "unknown"], "request", v("to"), t);
    case "payment.status_changed": return known(["pending", "partially_collected", "collected"], "money", v("to"), t);
    case "ticket.opened": return known(TICKET_TYPES, "ticket", v("type"), t);
    case "conversation.waiting": return known(["message", "handed_over", "answer_failed"], "wait", v("why"), t);
    case "conversation.status_changed": return known(["open", "closed"], "chat", v("to"), t);
    case "ticket.status_changed": return known(FLOW_TICKET_STATES, "ticketState", v("to"), t);
    case "problem.opened": case "problem.resolved": { const key = `reason.${v("reason")}`; const text = t(key); return text === key ? v("reason") : text; }
    default: return v("to");
  }
}
