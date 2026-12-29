import type { Payment } from "../../lib/api/orders";
import type { TagTone } from "../../components/ui/Tag";

/** How each COD payment state is shown; `orders.payState.<state>` is its label. */
const TONE: Record<string, TagTone> = {
  pending: "neutral",
  partially_collected: "warning",
  collected: "success",
  failed: "alert",
  returned: "alert",
};

export interface CodState {
  /** Known states only; anything else is shown as the server sent it. */
  state: string;
  known: boolean;
  tone: TagTone;
  collectedMinor: number;
  outstandingMinor: number;
  overMinor: number;
}

/** What the courier's statements report for this order's COD; null for other payment methods. */
export function codState(
  payment: Pick<Payment, "method" | "status" | "amountMinor" | "collectedMinor">,
): CodState | null {
  if (payment.method !== "cod") return null;
  const state = payment.status === "pending_collection" ? "pending" : payment.status;
  const cash = Math.max(payment.collectedMinor, 0);
  return {
    state,
    known: state in TONE,
    tone: TONE[state] ?? "neutral",
    collectedMinor: payment.collectedMinor,
    outstandingMinor: Math.max(payment.amountMinor - cash, 0),
    overMinor: Math.max(cash - Math.max(payment.amountMinor, 0), 0),
  };
}
