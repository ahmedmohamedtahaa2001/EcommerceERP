/**
 * The rules of the call queue: what a call can end in, when to call again,
 * and why an order was cancelled. Pure: no database, no HTTP.
 * Design: docs/product/saturn-v2/CALL_QUEUE.md
 */

/** What an agent can record after a call. */
export const CALL_RESULTS = [
  "confirmed", "cancelled", "changed", "no_answer", "busy", "switched_off", "call_back", "wrong_number",
] as const;
export type CallResult = (typeof CALL_RESULTS)[number];

/** Nobody was reached: the call counts as a try and another one is planned. */
export const UNREACHED: readonly CallResult[] = ["no_answer", "busy", "switched_off"];

/** Order states in which the customer's answer is still wanted. */
export const AWAITING_ANSWER = ["pending", "on_hold", "validated"] as const;

/** Why a person cancelled an order. Short on purpose, so it can be counted. */
export const CANCEL_REASONS = [
  "changed_mind", "price", "shipping_cost", "delivery_time", "ordered_by_mistake", "duplicate",
  "unreachable", "wrong_number", "outside_area", "out_of_stock", "suspected_fake", "other",
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
/** Written by SATURN when no person here chose a reason. */
export const SYSTEM_CANCEL_REASONS = ["cancelled_in_shopify", "customer_reply"] as const;
export type RecordedCancelReason = CancelReason | (typeof SYSTEM_CANCEL_REASONS)[number];

export function isCancelReason(value: unknown): value is CancelReason {
  return typeof value === "string" && (CANCEL_REASONS as readonly string[]).includes(value);
}

/** After this many unanswered calls a person decides; no further call is planned. */
export const MAX_UNANSWERED_CALLS = 6;
/** Customers are called between 10:00 and 21:00 in Egypt. */
export const CALLING_HOURS = { from: 10, to: 21 } as const;
/** A callback can be promised up to this far ahead. */
export const MAX_CALLBACK_DAYS = 14;

const MINUTE = 60_000;
const RETRY_AFTER: Partial<Record<CallResult, number>> = {
  busy: 30 * MINUTE,
  no_answer: 3 * 60 * MINUTE,
  switched_off: 4 * 60 * MINUTE,
};

const cairoClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export function withinCallingHours(at: Date): boolean {
  const hour = Number(cairoClock.formatToParts(at).find((p) => p.type === "hour")!.value);
  return hour >= CALLING_HOURS.from && hour < CALLING_HOURS.to;
}

/** `at`, or the next moment customers may be called. Summer time is handled by the clock itself. */
export function nextCallingTime(at: Date): Date {
  if (withinCallingHours(at)) return at;
  const minute = Number(cairoClock.formatToParts(at).find((p) => p.type === "minute")!.value);
  let next = new Date(at.getTime() - minute * MINUTE - (at.getTime() % MINUTE) + 60 * MINUTE);
  while (!withinCallingHours(next)) next = new Date(next.getTime() + 60 * MINUTE);
  return next;
}

export type FollowUp =
  /** Call again at this time. */
  | { kind: "call"; at: Date }
  /** Too many unanswered calls, a wrong number or a wanted change: a person decides now. */
  | { kind: "decide" }
  /** The customer answered; nothing follows. */
  | { kind: "none" };

/** What follows a call. `unanswered` counts this one too. */
export function followUpAfter(result: CallResult, unanswered: number, now: Date, callbackAt: Date | null, maxTries: number = MAX_UNANSWERED_CALLS): FollowUp {
  if (result === "confirmed" || result === "cancelled") return { kind: "none" };
  if (result === "changed" || result === "wrong_number") return { kind: "decide" };
  // The customer chose this time: kept as it is.
  if (result === "call_back") return callbackAt ? { kind: "call", at: callbackAt } : { kind: "decide" };
  if (unanswered >= maxTries) return { kind: "decide" };
  return { kind: "call", at: nextCallingTime(new Date(now.getTime() + RETRY_AFTER[result]!)) };
}

/** Why a callback time is refused, or null when it is fine. */
export function callbackProblem(at: Date | null, now: Date): string | null {
  if (!at || Number.isNaN(at.getTime())) return "Choose when to call back.";
  if (at.getTime() < now.getTime() + MINUTE) return "The time to call back must be in the future.";
  if (at.getTime() > now.getTime() + MAX_CALLBACK_DAYS * 24 * 60 * MINUTE) return `A call can be planned up to ${MAX_CALLBACK_DAYS} days ahead.`;
  return null;
}

/** What a business may choose about its queue. */
export interface QueueRules {
  /** Unanswered calls before a person decides. */
  maxTries: number;
  /** Customers nobody touched for this many hours after their time go back to everyone. Null: never. */
  giveBackAfterHours: number | null;
}
export const DEFAULT_QUEUE_RULES: QueueRules = { maxTries: MAX_UNANSWERED_CALLS, giveBackAfterHours: null };

/** Why these rules are refused, or null when they are fine. */
export function queueRulesProblem(value: unknown): string | null {
  const v = (value ?? {}) as Record<string, unknown>;
  const whole = (n: unknown, from: number, to: number) => typeof n === "number" && Number.isInteger(n) && n >= from && n <= to;
  if (!whole(v.maxTries, 2, 12)) return "maxTries must be a whole number from 2 to 12.";
  if (v.giveBackAfterHours !== null && !whole(v.giveBackAfterHours, 1, 72)) return "giveBackAfterHours must be a whole number from 1 to 72, or null.";
  return null;
}

/** How much work moves: everything, a number of customers, or until giver and receivers have about the same. */
export type MoveHow = { kind: "all" } | { kind: "count"; count: number } | { kind: "balance" };

/**
 * Who receives which customer. `movable` in the order they should go;
 * `giverLoad` also counts the ones that stay. Each goes to whoever has the
 * least at that moment.
 */
export function planMoves(
  movable: readonly string[], giverLoad: number, receivers: readonly { userId: string; load: number }[], how: MoveHow,
): { customer: string; to: string }[] {
  const load = new Map(receivers.map((r) => [r.userId, r.load]));
  const moves: { customer: string; to: string }[] = [];
  if (load.size === 0) return moves;
  let giver = giverLoad;
  for (const customer of how.kind === "count" ? movable.slice(0, how.count) : movable) {
    const [to, least] = [...load].reduce((a, b) => (b[1] < a[1] ? b : a));
    if (how.kind === "balance" && giver - least < 2) break;
    moves.push({ customer, to });
    load.set(to, least + 1);
    giver -= 1;
  }
  return moves;
}
