import { z } from "zod";

/**
 * What the domains of SATURN tell each other: every event on the log
 * (`outbox_events`), its version and what it holds. The database writes them
 * with the change itself (migration 20270110000100); whoever reads the log
 * reads by this list. An event that is not as written here starts nothing and
 * goes to the dead letters, where a person sees it.
 *
 * Payloads hold ids, states and codes. Never a name, phone, text or amount:
 * whoever needs those asks the domain that owns them, and gets today's.
 *
 * Changing one: a new optional key needs nothing. Anything else is a new
 * version: add it beside the old one and keep both until no row of the old one
 * can still start anything (a day).
 */

export const EVENT_DOMAINS = ["sales", "fulfillment", "finance", "support", "customers", "integration", "catalog"] as const;
export type EventDomain = (typeof EVENT_DOMAINS)[number];

interface EventSpec {
  domain: EventDomain;
  aggregate: string;
  /** What is true when this event is there. */
  means: string;
  /** Payload by version. Unknown extra keys are allowed, so a producer may add some first. */
  versions: Readonly<Record<number, z.ZodType>>;
}

const state = z.string().min(1).max(60);
const id = z.string().uuid();
const moved = z.looseObject({ from: state.optional(), to: state });
const spec = (domain: EventDomain, aggregate: string, means: string, v1: z.ZodType): EventSpec => ({ domain, aggregate, means, versions: { 1: v1 } });

export const DOMAIN_EVENTS = {
  "order.created": spec("sales", "order", "An order exists in SATURN, from any channel.", z.looseObject({ channel: state })),
  "order.status_changed": spec("sales", "order", "The order moved to another state. Quiet when the step was only passed over.", moved),
  "order.edited": spec("sales", "order", "A person changed the address or the items.", z.looseObject({ what: z.enum(["address", "items"]) })),

  "call_task.created": spec("sales", "call_task", "The order waits for a confirmation.", z.looseObject({ status: state })),
  "call_task.assigned": spec("sales", "call_task", "Somebody has this customer to call.", z.looseObject({ userId: id })),
  "call_task.released": spec("sales", "call_task", "A customer who was somebody's to call is nobody's now.", z.looseObject({})),
  "call_task.status_changed": spec("sales", "call_task", "It went from messages to a person, was settled, or was opened again.", moved),
  "call.recorded": spec("sales", "call_task", "One try to reach the customer and how it ended. followUp: another was promised.",
    z.looseObject({ channel: state, outcome: state, followUp: z.boolean().optional() })),

  "shipment.request_changed": spec("fulfillment", "shipment_request", "What became of asking the courier for a parcel. \"unknown\": it may exist.", moved),
  "shipment.created": spec("fulfillment", "shipment", "SATURN knows a parcel. Quiet when a person linked one that was there.", z.looseObject({ carrier: state })),
  "shipment.status_changed": spec("fulfillment", "shipment", "The courier reported a state. Quiet when it only said the same again. Says nothing about money.", moved),

  "return.requested": spec("fulfillment", "return", "A customer's return was written down.", z.looseObject({ reason: state })),
  "return.refused_parcel_received": spec("fulfillment", "return", "A parcel refused at the door is back in the warehouse.", z.looseObject({ reason: state })),
  "return.status_changed": spec("fulfillment", "return", "The return moved on. With the results of the inspection once there are some. It is neither a refund nor stock.",
    z.looseObject({ from: state.optional(), to: state, kind: state, outcomes: z.array(state).optional() })),
  "refund.status_changed": spec("fulfillment", "refund", "A refund was asked for or approved. No state says the money was paid back.", moved),

  "payment.status_changed": spec("finance", "payment", "The payment's own state changed.", z.looseObject({ method: state, from: state.optional(), to: state })),
  "payment.collected": spec("finance", "payment", "Cash on delivery is in, by the payment itself. Quiet when it was taken back.", z.looseObject({ method: state })),

  "problem.opened": spec("sales", "problem", "Something about an order needs a person. Quiet when an automation opened it, or it is old.", z.looseObject({ reason: state })),
  "problem.resolved": spec("sales", "problem", "It is dealt with.", z.looseObject({ reason: state })),
  "exception.overdue": spec("sales", "problem", "A problem is past its time. An older event: it holds the whole record.", z.looseObject({ id })),

  "ticket.opened": spec("support", "ticket", "A customer's question or complaint was written down.", z.looseObject({ type: state, priority: state })),
  "ticket.status_changed": spec("support", "ticket", "The ticket moved on.", z.looseObject({ type: state, from: state.optional(), to: state })),

  "conversation.waiting": spec("support", "conversation", "A customer waits for a person's answer: they wrote something nobody else read, or an automation gave the chat to a person.",
    z.looseObject({ channel: state, why: z.enum(["message", "handed_over", "answer_failed"]) })),
  "conversation.answered": spec("support", "conversation", "The provider took a person's answer. Not that it arrived.", z.looseObject({ channel: state })),
  "conversation.message_failed": spec("support", "conversation", "A person's answer did not reach the customer, now or later.", z.looseObject({ channel: state })),
  "conversation.status_changed": spec("support", "conversation", "It was closed, or opened again.", moved),
  "conversation.assigned": spec("support", "conversation", "Somebody takes care of it.", z.looseObject({ userId: id })),

  "customer.message_read": spec("integration", "message", "A customer's message was read. readBy is empty when it answered nothing we asked.", z.looseObject({ channel: state, readBy: state.optional() })),
  "customer.consent_changed": spec("customers", "customer", "What the customer allows, for a channel and a purpose.", z.looseObject({ channel: state, purpose: state, granted: z.boolean() })),
  "customer.opted_out": spec("customers", "customer", "This number wants no more offers.", z.looseObject({ source: state })),

  "product.created": spec("catalog", "product", "A product was added here. An older event: it holds the whole record.", z.looseObject({ id })),
  "product.deleted": spec("catalog", "product", "A product was deleted here.", z.looseObject({ id })),
} as const satisfies Readonly<Record<string, EventSpec>>;

export type DomainEventType = keyof typeof DOMAIN_EVENTS;
export const DOMAIN_EVENT_TYPES = Object.keys(DOMAIN_EVENTS) as DomainEventType[];
export const isDomainEventType = (type: string): type is DomainEventType => Object.hasOwn(DOMAIN_EVENTS, type);

/** Why an event is on record but starts nothing. */
export const QUIET_REASONS = ["implied", "linked_by_hand", "repeated", "historical", "opened_by_automation", "withdrawn"] as const;

/** What is wrong with an event, or null. Never holds the payload's values, only where it goes wrong. */
export function eventProblem(event: { type: string; version: number; payload: unknown }): string | null {
  if (!isDomainEventType(event.type)) return `unknown_type ${event.type.slice(0, 80)}`;
  const shape = (DOMAIN_EVENTS[event.type].versions as Readonly<Record<number, z.ZodType>>)[event.version];
  if (!shape) return `unknown_version ${event.version}`;
  const read = shape.safeParse(event.payload);
  return read.success ? null : `bad_payload ${[...new Set(read.error.issues.map((i) => i.path.join(".") || "(all)"))].join(", ").slice(0, 200)}`;
}
