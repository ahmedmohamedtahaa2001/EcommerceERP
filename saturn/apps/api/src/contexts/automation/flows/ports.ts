import type { CancelReason } from "@saturn/domain";

/**
 * What flows ask of the rest of SATURN. Each call goes through the same
 * service a person's click uses, so a flow can do nothing those would refuse.
 * Implemented in the composition root (operations/flow-ports.ts).
 */
export interface FlowPorts {
  /**
   * The customer's own word, with the message it came in. "done": the order is
   * now what they said. "kept": it waits, where a person already sees it.
   * "refused": the order does not allow it, and nobody knows yet.
   */
  customerSaid(tenantId: string, orderId: string, said: "confirmed" | "cancelled", messageId: string, reason: CancelReason | null): Promise<"done" | "kept" | "refused">;
  /** The customer wrote something nobody could place: kept on the order, and an open question goes to a person. Once per message. */
  customerWrote(tenantId: string, orderId: string, words: string, messageId: string): Promise<void>;
  /** The customer wants a call on this day. */
  callOn(tenantId: string, orderId: string, day: string, messageId: string): Promise<boolean>;
  /** Moves the order on the business's own rule; never a cancellation. False: the order's state does not allow it. */
  move(tenantId: string, orderId: string, to: "confirmed" | "on_hold", note: string): Promise<boolean>;
  /** Who will call this customer; null picks whoever has the fewest. False: there is nothing to call about, or nobody. */
  assignCaller(tenantId: string, orderId: string, userId: string | null): Promise<{ userId: string; name: string | null } | null>;
  tag(tenantId: string, orderId: string, add: string[], remove: string[]): Promise<void>;
  /** An internal note on the order, never shown to the customer. The same `step` twice writes one note. */
  note(tenantId: string, orderId: string, text: string, step: string): Promise<void>;
  /** Puts it on the Problems page, once for a step of a run. */
  problem(tenantId: string, orderId: string, code: string, details: Record<string, unknown>, hours: number, ownerId: string | null, eachMessage?: boolean): Promise<void>;
  /** Makes the parcel at the courier, with every check of the To ship page. `unclear`: it may exist, so nobody tries again blindly. */
  ship(tenantId: string, orderId: string): Promise<{ ok: boolean; trackingNumber?: string | undefined; error?: string | undefined; unclear?: boolean | undefined }>;
}
