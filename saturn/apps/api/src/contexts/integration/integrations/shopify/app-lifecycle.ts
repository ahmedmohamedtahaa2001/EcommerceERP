import type { Pool } from "pg";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { runAsServer } from "../../../../infrastructure/supabase/request-context";

/**
 * Shopify app lifecycle: what SATURN does when the store owner removes
 * SATURN's app from the store (`app/uninstalled`), and how a reinstall
 * brings the link back.
 *
 * Uninstall switches the store link off and forgets the access tokens
 * Shopify has just revoked. Every sync step, token lookup and webhook check
 * already requires an active link, so nothing reads or writes the store
 * again. Business data (products, orders, customers, stock, history) is
 * never touched. People's edits still waiting to go to Shopify are kept but
 * marked failed, so they are not sent weeks later by surprise; a person can
 * send them again once the store is linked again.
 *
 * Reinstall is the super administrator saving the store link again: Shopify
 * must accept the credentials first (`ShopifyService.saveConnection`), which
 * sets `linked_at` and clears `uninstalled_at`.
 */

/** What an `app/uninstalled` delivery does. */
export type UninstallDecision =
  /** Switch the link off and drop the tokens. */
  | "uninstall"
  /** A duplicate: the link is already off for this uninstall. Nothing changes. */
  | "already-uninstalled"
  /** Triggered before the link was last saved and verified: a late delivery from an earlier install. Ignored. */
  | "stale";

export interface LinkLifecycleState {
  active: boolean;
  uninstalledAt: Date | null;
  linkedAt: Date | null;
}

/**
 * Decides what an uninstall delivery does. Pure, for tests.
 *
 * Shopify can deliver a webhook late or more than once, so a delivery that
 * was triggered before the super administrator last re-linked the store
 * (with credentials Shopify accepted, which proves the app was installed
 * then) belongs to an earlier install: acting on it would switch off a
 * working store. Without a trigger time, the delivery is trusted (switching
 * off is the safe direction: the super administrator can re-link).
 */
export function uninstallDecision(link: LinkLifecycleState, triggeredAt: Date | null): UninstallDecision {
  if (triggeredAt && link.linkedAt && triggeredAt.getTime() < link.linkedAt.getTime()) return "stale";
  if (!link.active && link.uninstalledAt) return "already-uninstalled";
  return "uninstall";
}

/**
 * `X-Shopify-Triggered-At` → Date, or null when absent or unreadable.
 * Shopify sends RFC 3339 with up to nanoseconds ("…T14:30:00.123456789Z");
 * the fraction is cut to milliseconds before parsing. Pure.
 */
export function parseTriggeredAt(value: string | null | undefined): Date | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/(\.\d{3})\d+/, "$1");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/** Shown on each edit that was waiting to go to Shopify when the app was removed. */
export const UNINSTALLED_EDIT_NOTE =
  "Not sent: the SATURN app was removed from the Shopify store. Send it again once the store is linked again.";

export interface UninstallResult {
  decision: UninstallDecision | "not-linked";
  /** People's edits that were waiting and are now marked failed (not sent). */
  editsHeld: number;
}

export class ShopifyAppLifecycle {
  constructor(private readonly pool: Pool) {}

  /**
   * Applies an `app/uninstalled` delivery (signature already checked). One
   * transaction, row locked: two deliveries at once cannot both act, and the
   * change is saved before Shopify gets its answer. Idempotent.
   */
  uninstalled(tenantId: string, triggeredAt: Date | null): Promise<UninstallResult> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ active: boolean; uninstalled_at: Date | null; linked_at: Date | null }>(
          `select active, uninstalled_at, linked_at from shopify_connections
            where organization_id = $1 for update`,
          [tenantId],
        );
        const row = r.rows[0];
        if (!row) return { decision: "not-linked", editsHeld: 0 };
        const decision = uninstallDecision(
          { active: row.active, uninstalledAt: row.uninstalled_at, linkedAt: row.linked_at },
          triggeredAt,
        );
        if (decision !== "uninstall") return { decision, editsHeld: 0 };
        // Shopify revoked the access tokens: forget them. The app's client
        // ID and secret stay (sealed): they verify late duplicates of this
        // webhook and let the super administrator re-link without retyping.
        await client.query(
          `update shopify_connections
              set active = false,
                  uninstalled_at = coalesce($2, now()),
                  token = null, token_expires_at = null, admin_token = null,
                  updated_at = now()
            where organization_id = $1`,
          [tenantId, triggeredAt],
        );
        const held = await client.query(
          `update shopify_pending_writes
              set status = 'failed', last_error = $2, next_attempt_at = null, last_attempt_at = now()
            where organization_id = $1 and done_at is null and status = 'pending'`,
          [tenantId, UNINSTALLED_EDIT_NOTE],
        );
        return { decision, editsHeld: held.rowCount ?? 0 };
      }),
    );
  }
}
