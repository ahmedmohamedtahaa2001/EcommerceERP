import { createHash } from "node:crypto";

import type { InboxStatus } from "./types";

/** After this many failed tries a delivery is `dead` (shown on the health screen). */
export const MAX_INBOX_ATTEMPTS = 8;

/** A `processing` row older than this was left by a crashed worker. */
export const STALE_CLAIM_MS = 10 * 60_000;

/** Processed deliveries are kept this long, then pruned. */
export const INBOX_RETENTION_DAYS = 30;

/**
 * Wait before the next try: 10 s, 30 s, 2 min, 10 min, 30 min, 1 h, 2 h…
 * with ±20% jitter so a burst of failures does not retry in lockstep. Pure.
 */
export function inboxRetryDelayMs(attemptsSoFar: number, random: () => number = Math.random): number {
  const steps = [10_000, 30_000, 120_000, 600_000, 1_800_000, 3_600_000, 7_200_000];
  const base = steps[Math.min(Math.max(attemptsSoFar, 1), steps.length) - 1]!;
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Status after a failed try. Pure. */
export function statusAfterInboxFailure(attemptsSoFar: number, max = MAX_INBOX_ATTEMPTS): InboxStatus {
  return attemptsSoFar >= max ? "dead" : "failed";
}

/**
 * Shopify: X-Shopify-Webhook-Id is the same on every retry of a delivery
 * (shopify.dev, "Verify webhook deliveries"). Without it (a hand-made
 * webhook or an old proxy), the body's hash stands in. Pure.
 */
export function shopifyDeliveryId(webhookId: string | undefined, topic: string, rawBody: string): string {
  const id = webhookId?.trim();
  if (id) return id.slice(0, 200);
  return `body:${createHash("sha256").update(`${topic}\n${rawBody}`).digest("hex")}`;
}

/**
 * Bosta sends no delivery id (docs.bosta.co, "Get delivery status via
 * webhook"), so one is derived: the same parcel, state and timestamp is the
 * same update, however often it is sent. Pure.
 */
export function bostaDeliveryId(body: unknown): string {
  const b = (body ?? {}) as { trackingNumber?: unknown; state?: unknown; timeStamp?: unknown; _id?: unknown };
  const key = [b.trackingNumber, b.state, b.timeStamp, b._id].map((v) => (v === undefined || v === null ? "" : String(v))).join("|");
  return `bosta:${createHash("sha256").update(key).digest("hex")}`;
}
