import { exitsOf, fillWords, rulesHold, type FlowGraph } from "@saturn/contracts";

import type { OrderNow } from "./facts";

export interface PreviewStep {
  nodeId: string;
  kind: string;
  exits: string[];
  /** The way it goes on in this preview. */
  exit: string;
  /** SATURN knows this one from the order; the others can be chosen. */
  decided: boolean;
  text: string | null;
  /** The approved template that is sent instead of the text, with its filled-in values: Meta keeps its words. */
  template: { name: string; values: string[] } | null;
}

const EXPECTED: Record<string, string> = { message: "sent", notify_team: "sent", set_status: "updated", assign: "assigned", ship: "created", upsell: "accepted" };

/** Walks the flow as a run would, sending and changing nothing. Pure. */
export function previewFlow(graph: FlowGraph, order: Pick<OrderNow, "facts" | "words">, picks: Record<string, unknown>, now: Date): PreviewStep[] {
  const out: PreviewStep[] = [];
  const seen = new Set<string>();
  let node = graph.nodes.find((n) => n.kind === "trigger");
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    const exits = exitsOf(node);
    const { config, kind, id } = node;
    const known = kind === "check" ? (rulesHold(config.match ?? "all", config.rules ?? [], order.facts, config.groups) ? "yes" : "no")
      : kind === "check_address" ? (order.facts.address_complete === true ? "complete" : "incomplete") : null;
    const picked = exits.find((e) => e === picks[id]);
    // The business's own cancellation always waits for a person.
    const asked = kind === "set_status" && config.to === "cancelled" ? "not_updated" : null;
    const exit = known ?? asked ?? picked ?? EXPECTED[kind] ?? exits[0]!;
    const text = config.text ? fillWords(config.text, order.words(/[\u0600-\u06ff]/.test(config.text) ? "ar" : "en", now)) : null;
    out.push({ nodeId: id, kind, exits, exit, decided: known !== null || asked !== null || exits.length === 1, text,
      template: config.template && config.channel !== "sms" ? { name: config.template, values: (config.params ?? []).map((p) => fillWords(p, order.words(/[\u0600-\u06ff]/.test(p) ? "ar" : "en", now))) } : null });
    const to = graph.edges.find((e) => e.from === id && e.exit === exit)?.to;
    node = graph.nodes.find((n) => n.id === to);
  }
  return out;
}

/** An invented order, for looking at a flow before there is a real one to try. */
export const SAMPLE_ORDER: Pick<OrderNow, "facts" | "words"> = {
  facts: {
    status: "validated", order_number: "1001", channel: "shopify", governorate: ["القاهرة", "Cairo"], city: "مدينة نصر", payment: "cod", total: 850, subtotal: 800, discount: 0,
    shipping_fee: 50, pieces: 2, products: 1, skus: ["SKU-1"], tags: [], address_complete: true, possible_duplicate: false, assigned: false, call_attempts: 0, has_parcel: false,
    courier: "", shipment_status: null, offer_accepted: false,
    order_age_hours: 1, state_age_hours: 1, hour: 12, weekday: "sunday", last_call: null, amount_due: 850, collected: false, open_problems: 0, customer_orders: 1, customer_delivered: 0, customer_refused: 0, customer_cancelled: 0,
    customer_delivered_percent: null, customer_refused_percent: null, customer_cancelled_percent: 0, customer_spent: 0,
  },
  words: (lang) => lang === "ar"
    ? { name: "منى أحمد", first_name: "منى", order: "1001", amount: "850 جنيه", tracking: "12345678", courier: "Bosta", status: "متأكد", city: "مدينة نصر", address: "12 شارع المثال، مدينة نصر", items: "2 × منتج", store: "المتجر", today: "اليوم", tomorrow: "بكرة" }
    : { name: "Mona Ahmed", first_name: "Mona", order: "1001", amount: "850 EGP", tracking: "12345678", courier: "Bosta", status: "confirmed", city: "Nasr City", address: "12 Example St, Nasr City", items: "2 × Product", store: "The store", today: "today", tomorrow: "tomorrow" },
};
