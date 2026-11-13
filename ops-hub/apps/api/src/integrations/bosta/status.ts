import type { CarrierStatus } from "@ops-hub/integrations";
import { nextStates, type OrderState } from "@ops-hub/domain";

/**
 * Bosta delivery state codes (docs.bosta.co, "Get shipment status via
 * webhook") to Ops Hub shipment statuses. A code not listed here is kept on
 * the shipment's history but doesn't change its status.
 */
export const BOSTA_STATES: Record<number, CarrierStatus> = {
  10: "label_created", // Pickup requested
  11: "label_created", // Waiting for route
  20: "label_created", // Route assigned
  21: "carrier_accepted", // Picked up from business
  22: "in_transit", // Heading to customer (return/exchange pickup)
  23: "in_transit", // Picked up from consignee (return/exchange)
  24: "arrived_hub", // Received at warehouse
  25: "carrier_accepted", // Fulfilled
  30: "in_transit", // In transit between hubs
  40: "in_transit", // Picking up (cash collection)
  41: "out_for_delivery", // Out for delivery
  45: "delivered",
  46: "returned_to_sender", // Returned to business
  47: "delivery_exception", // Exception
  48: "cancelled", // Terminated
  49: "cancelled", // Canceled
  60: "returned_to_sender", // Returned to stock
  100: "lost_claim_required", // Lost
  101: "lost_claim_required", // Damaged
  102: "delivery_exception", // Investigation
  103: "delivery_exception", // Awaiting your action
  105: "delivery_exception", // On hold
};

/** Where the order should end up for a shipment status; null leaves the order alone. */
export function orderTargetFor(status: CarrierStatus): OrderState | null {
  switch (status) {
    case "carrier_accepted":
    case "in_transit":
    case "arrived_hub":
      return "shipped";
    case "out_for_delivery":
      return "out_for_delivery";
    case "delivered":
      return "delivered";
    case "returned_to_sender":
      return "returned_to_sender";
    default:
      return null;
  }
}

/** Steps an order can be taken through without a person deciding something. */
const AUTOMATIC: ReadonlySet<OrderState> = new Set<OrderState>([
  "confirmed",
  "allocated",
  "label_created",
  "shipped",
  "out_for_delivery",
  "delivered",
  "returned_to_sender",
]);

/**
 * The shortest chain of allowed steps from `from` to `to`, e.g. allocated →
 * label_created → shipped. Empty when already there or when it can't be
 * reached automatically (an order still pending needs validating first,
 * which checks and reserves stock).
 */
export function pathTo(from: OrderState, to: OrderState): OrderState[] {
  if (from === to) return [];
  const previous = new Map<OrderState, OrderState>();
  const queue: OrderState[] = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of nextStates(current)) {
      if (!AUTOMATIC.has(next) || previous.has(next) || next === from) continue;
      previous.set(next, current);
      if (next === to) {
        const path: OrderState[] = [];
        for (
          let step: OrderState | undefined = to;
          step && step !== from;
          step = previous.get(step)
        ) {
          path.unshift(step);
        }
        return path;
      }
      queue.push(next);
    }
  }
  return [];
}
