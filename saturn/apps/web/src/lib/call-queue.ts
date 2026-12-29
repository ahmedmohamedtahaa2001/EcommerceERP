/** The same lists as packages/domain/src/call-queue.ts; a test keeps them equal. */
export const CALL_RESULTS = ["confirmed", "cancelled", "changed", "no_answer", "busy", "switched_off", "call_back", "wrong_number"] as const;
export type CallResult = (typeof CALL_RESULTS)[number];
export const CANCEL_REASONS = [
  "changed_mind", "price", "shipping_cost", "delivery_time", "ordered_by_mistake", "duplicate",
  "unreachable", "wrong_number", "outside_area", "out_of_stock", "suspected_fake", "other",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
