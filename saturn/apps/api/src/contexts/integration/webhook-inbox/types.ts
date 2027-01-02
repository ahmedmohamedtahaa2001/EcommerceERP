/**
 * Durable inbox for provider webhooks (table `integration_inbox`, migration
 * 20261221000200). A webhook route verifies the sender, stores the delivery
 * once (by its delivery id) and answers at once; `InboxWorker` processes it.
 */

export const INBOX_PROVIDERS = ["shopify", "bosta", "whatsapp"] as const;
export type InboxProvider = (typeof INBOX_PROVIDERS)[number];
export type InboxStatus = "received" | "processing" | "processed" | "failed" | "dead";

export interface InboxEventInput {
  provider: InboxProvider;
  /** e.g. `orders/create`, `store-change`, `delivery-state`. */
  topic: string;
  /** Same value on every resend of one delivery (dedup key). */
  deliveryId: string;
  /** Shopify's X-Shopify-Event-Id: one event sent to several subscriptions. */
  eventId?: string | null;
  /** Provider's id of the record (order id, tracking number), for diagnosis. */
  externalResourceId?: string | null;
  payload: unknown;
}

export interface InboxEvent {
  id: string;
  organizationId: string;
  provider: InboxProvider;
  topic: string;
  deliveryId: string;
  eventId: string | null;
  externalResourceId: string | null;
  payload: unknown;
  status: InboxStatus;
  attempts: number;
  receivedAt: string;
  processedAt: string | null;
  nextAttemptAt: string;
  lastError: string | null;
}

/** Processes one stored delivery. Throwing marks it failed (retried later). */
export type InboxHandler = (event: InboxEvent) => Promise<void>;

/** Thrown by a handler that cannot run now (e.g. a sync holds the lock): retried soon, not an error. */
export class InboxRetryLater extends Error {
  constructor(
    message: string,
    readonly delayMs = 15_000,
  ) {
    super(message);
    this.name = "InboxRetryLater";
  }
}
