import { canStartReturn, nextStates, type OrderState } from "./order-state-machine";

/** Order states whose items may change: the order has to pass its check (again) before anything is packed. */
export const ITEMS_EDITABLE = ["pending", "on_hold"] as const;
/** Order states whose delivery address may change: the parcel has not left. */
export const ADDRESS_EDITABLE = ["pending", "validated", "on_hold", "confirmed", "allocated"] as const;

/** Why something can't be done to an order now. */
export type ActionRefusal = "permission" | "status" | "cancel_waiting" | "shipment_required";

export interface OrderAction {
  /** `move` goes to the status in `to`; `validate` is the check that holds stock. */
  action: "validate" | "move" | "cancel" | "edit_items" | "edit_address" | "start_return";
  to?: OrderState;
  allowed: boolean;
  reason?: ActionRefusal;
}

/**
 * What a person may do to an order, and why not. One answer for every screen;
 * the services check the same rules again when the action arrives.
 */
export function orderActions(
  status: OrderState,
  facts: { mayWrite: boolean; cancelWaiting: boolean; hasShipment: boolean },
): OrderAction[] {
  const say = (action: Omit<OrderAction, "allowed" | "reason">, refused: ActionRefusal | null): OrderAction => {
    const reason = facts.mayWrite ? refused : "permission";
    return reason ? { ...action, allowed: false, reason } : { ...action, allowed: true };
  };
  const waiting = facts.cancelWaiting ? "cancel_waiting" as const : null;
  const moves = nextStates(status).filter((to) => to !== "cancelled").map((to) =>
    to === "validated" ? say({ action: "validate" }, waiting)
      : say({ action: "move", to }, (to === "on_hold" ? null : waiting) ?? (to === "label_created" && !facts.hasShipment ? "shipment_required" : null)));
  const inState = (ok: boolean) => (ok ? null : "status" as const);
  return [
    ...moves,
    say({ action: "cancel" }, inState(nextStates(status).includes("cancelled")) ?? waiting),
    say({ action: "edit_items" }, inState((ITEMS_EDITABLE as readonly string[]).includes(status))),
    say({ action: "edit_address" }, inState((ADDRESS_EDITABLE as readonly string[]).includes(status))),
    say({ action: "start_return" }, inState(canStartReturn(status))),
  ];
}
