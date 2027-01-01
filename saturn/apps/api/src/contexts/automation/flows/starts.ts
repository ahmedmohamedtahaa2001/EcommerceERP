import { CUSTOMER_STEPS, TRIGGER_EVENTS, type FlowGraph, type FlowNode, type FlowTrigger } from "@saturn/contracts";

/**
 * Which events start a flow. The runner looks for them with this, and the
 * "why did it not start" page explains by it, so both always agree.
 */

/** Events older than this start nothing: a late import must not message yesterday's customers. */
export const LOOKBACK_HOURS = 24;
/** For flows that may run again for an order: a stop for two flows that wake each other. */
export const RUNS_PER_ORDER_A_DAY = 5;
/** An old order that moves in a clean-up must not message its customer: the usual confirmation has the same limit. */
const ORDER_AGE_DAYS = 14;
/** Orders on the way or delivered may be older. */
const SENT_ORDER_AGE_DAYS = 60;

/** Events an order can have before it is sent; later ones come with older orders. */
const early = (type: FlowTrigger, is: string | undefined) =>
  ["order_created", "call_released", "call_result", "call_opened", "call_assigned"].includes(type) || ((type === "order_status" || type === "order_waiting") && ["pending", "validated", "on_hold", "confirmed"].includes(is ?? ""));

export const startOf = (graph: FlowGraph): FlowNode | undefined => graph.nodes.find((n) => n.kind === "trigger");
/** At most one run for an order, ever. */
export const onceForOrder = (start: FlowNode): boolean => start.config.oncePerOrder !== false;

/** The oldest an order may be, in days, for a flow that writes to its customer. Null: any age. */
export function orderAgeDays(graph: FlowGraph): number | null {
  const start = startOf(graph)?.config;
  if (!start?.type || !graph.nodes.some((n) => (CUSTOMER_STEPS as readonly string[]).includes(n.kind))) return null;
  return (early(start.type, start.is) ? ORDER_AGE_DAYS : SENT_ORDER_AGE_DAYS)
    // The time it had to wait is not its fault.
    + (start.type === "order_waiting" ? Math.ceil((start.minutes ?? 0) / 1440) : 0);
}

/** Orders for which this start is no news any more. */
export const overFor = (type: FlowTrigger): readonly string[] =>
  type === "order_created" ? ["cancelled"]
    // Linking the old parcel of an order that is over is not news for the customer.
    : type === "shipment_created" ? ["delivered", "closed", "returned_to_sender", "cancelled"] : [];

/** The choice of this start, or "" for any. */
export const chosen = (start: FlowNode): string => {
  const { type, is } = start.config;
  return !type || type === "manual" ? "" : type !== "order_waiting" && !TRIGGER_EVENTS[type]?.choice ? "" : is ?? "";
};

/** Whether the payload is what this start waits for. The same rule as `eventsSql`. */
export function payloadFits(start: FlowNode, payload: Readonly<Record<string, unknown>>): boolean {
  const spec = start.config.type ? TRIGGER_EVENTS[start.config.type] : null;
  if (!spec) return false;
  if (Object.entries(spec.only ?? {}).some(([k, v]) => payload[k] !== v)) return false;
  if (!spec.choice) return true;
  const value = payload[spec.choice];
  const is = chosen(start);
  return (is === "" || value === is) && (!spec.values || (typeof value === "string" && spec.values.includes(value)));
}

/**
 * The event is that its time is over: so long after the order came to this
 * state, if it is still there. Coming back to the state starts the time again,
 * so only the last time counts. Last is what was written last: the courier's
 * and the store's news carry the time it happened there, which can be before
 * ours. No domain can announce this, so it is the one start that looks at the
 * orders' history itself instead of the log.
 */
const waitingSql = (minutes: number) => `select null::uuid, x.id, x.order_id, x.created_at + make_interval(mins => ${minutes}), null::uuid from order_events x join orders q on q.id = x.order_id and q.status = $2
   where x.organization_id = $1 and x.to_status = $2 and x.created_at <= now() - make_interval(mins => ${minutes})
     and x.created_at > now() - make_interval(mins => ${minutes}, hours => 25)
     and not exists (select 1 from order_events y where y.order_id = x.order_id and y.to_status is not null and (y.recorded_at, y.id) > (x.recorded_at, x.id))`;

/** A word of our own lists, never a user's. Checked all the same, as it goes into the text of the query. */
const word = (v: string): string => {
  if (!/^[A-Za-z0-9_.]{1,60}$/.test(v)) throw new Error("not a plain word");
  return `'${v}'`;
};

/**
 * What starts a flow, as rows (event, source row, order, when, story).
 * `$1` the business, `$2` the choice. Null: no event does.
 */
export function eventsSql(start: FlowNode): string | null {
  const { type, minutes } = start.config;
  if (!type || type === "manual") return null;
  // A whole number, made one here because it goes into the text of the query.
  if (type === "order_waiting") return waitingSql(Math.max(1, Math.trunc(Number(minutes) || 0)));
  const spec = TRIGGER_EVENTS[type];
  if (!spec) return null;
  return `select e.id, e.source_id, e.order_id, e.occurred_at, e.correlation_id from outbox_events e
   where e.organization_id = $1 and e.event_type = ${word(spec.event)} and e.quiet is null and e.published_at is not null and e.producer is not null and e.order_id is not null
     and e.occurred_at > now() - interval '${LOOKBACK_HOURS} hours'
     and ${spec.choice ? `($2 = '' or e.payload ->> ${word(spec.choice)} = $2)` : "$2 = ''"}
     ${spec.choice && spec.values ? `and e.payload ->> ${word(spec.choice)} in (${spec.values.map(word).join(", ")})` : ""}
     ${Object.entries(spec.only ?? {}).map(([k, v]) => `and e.payload ->> ${word(k)} = ${word(v)}`).join(" ")}
     ${spec.notByAutomation ? "and e.causation_id is null" : ""}`;
}
