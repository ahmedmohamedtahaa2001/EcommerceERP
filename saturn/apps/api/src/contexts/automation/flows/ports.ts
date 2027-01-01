import type { CancelReason } from "@saturn/domain";
import type { PoolClient } from "pg";

/**
 * What a domain answers when it is asked to do something: done (`already`: it
 * was there, nothing was made twice), or no, with a code a screen can explain.
 * A fault of ours is thrown instead, so nobody takes it for a "no".
 */
export type ActionResult = { ok: true; id: string; already?: boolean } | { ok: false; reason: string };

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
  /** A person calls this customer about the confirmation. Only while the order waits for one; there is never a second task. */
  openCall(tenantId: string, orderId: string): Promise<ActionResult>;
  /** A ticket for the support desk, about this order and its customer. The same `key` twice makes one. */
  openTicket(tenantId: string, orderId: string, ticket: { type: string; subject: string; body?: string; key: string }): Promise<ActionResult>;
  /** The customer's chat is for a person now. "no_conversation": this customer has none. The same `key` twice is one hand-over. */
  handOver(tenantId: string, orderId: string, ask: { key: string; userId: string | null; why: string }): Promise<ActionResult>;
  /**
   * Asks for the refund of an inspected return. The returns desk decides
   * whether and how much; a person always approves it, and no money moves.
   */
  requestRefund(tenantId: string, orderId: string, ask: { returnId: string | null; key: string }): Promise<ActionResult>;
  /** The open calls of these orders go from messages to people. In the caller's transaction. */
  toPeople(c: PoolClient, tenantId: string, orderIds: string[]): Promise<void>;
  /** The open question "did this step happen?" of a run is answered. In the caller's transaction. */
  unclearSettled(c: PoolClient, tenantId: string, orderId: string, runId: string, resolution: string | null): Promise<void>;
}

/** What drawing and watching flows needs of the other domains; the rest is the runner's. */
export type WatchPorts = Pick<FlowPorts, "toPeople" | "unclearSettled">;
