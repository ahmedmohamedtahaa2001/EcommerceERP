import type { TenantSyncLock } from "../../sync/tenant-lock";
import { syncAreasForTopic, type SyncArea } from "../../sync/sync-service";
import { InboxRetryLater, type InboxHandler } from "../../webhook-inbox/types";
import { ProductSyncBusyError, productGidFromWebhook, type DeletedProductAction } from "./product-sync";

export interface StoreChangeDeps {
  /** Whether the business's Shopify link is active (it may have been uninstalled since). */
  isLinked: (tenantId: string) => Promise<boolean>;
  /** Asks for a sync soon; `areas` null means a full sync. */
  requestSoon: (tenantId: string, areas: SyncArea[] | null) => void;
  /** The per-business sync lock (null when a sync holds it). */
  lock: TenantSyncLock;
  /** Archives one product if Shopify confirms it is gone. */
  archiveDeleted: (tenantId: string, productGid: string) => Promise<DeletedProductAction | "not-connected">;
  /** Tells the business's consoles an area changed. */
  changed: (tenantId: string, area: string) => void;
}

/**
 * Inbox handler for an optional store-change webhook (instant updates).
 *
 * - The link is no longer active (app uninstalled): done, nothing to read.
 * - `products/delete` with a product id: archive that product now, under the
 *   sync lock, only if Shopify no longer returns it (the incremental pull
 *   cannot see deletes). A running sync → retry later.
 * - Anything else: a sync soon, limited to the steps the topic touches
 *   (an unknown topic: a full sync).
 */
export function storeChangeHandler(deps: StoreChangeDeps): InboxHandler {
  return async (event) => {
    const tenantId = event.organizationId;
    const topic = (event.payload as { topic?: string } | null)?.topic ?? "";
    if (!(await deps.isLinked(tenantId))) return;
    const gid = topic === "products/delete" ? productGidFromWebhook(event.externalResourceId) : null;
    if (!gid) {
      deps.requestSoon(tenantId, syncAreasForTopic(topic));
      return;
    }
    const action = await deps.lock(tenantId, async () => {
      try {
        return await deps.archiveDeleted(tenantId, gid);
      } catch (error) {
        if (error instanceof ProductSyncBusyError) return null;
        throw error;
      }
    });
    if (action === null) throw new InboxRetryLater("A Shopify sync for this business is running.");
    if (action === "archive") deps.changed(tenantId, "products");
  };
}
