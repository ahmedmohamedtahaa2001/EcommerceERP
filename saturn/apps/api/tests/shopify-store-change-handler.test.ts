import { describe, expect, it } from "vitest";

import { ProductSyncBusyError } from "../src/contexts/integration/integrations/shopify/product-sync";
import { storeChangeHandler, type StoreChangeDeps } from "../src/contexts/integration/integrations/shopify/store-change-handler";
import type { SyncArea } from "../src/contexts/integration/sync/sync-service";
import { InboxRetryLater, type InboxEvent } from "../src/contexts/integration/webhook-inbox/types";

const A = "00000000-0000-4000-8000-0000000000e1";
const B = "00000000-0000-4000-8000-0000000000e2";

function event(topic: string, resourceId: string | null = "7001", tenant = A): InboxEvent {
  return { organizationId: tenant, payload: { topic }, externalResourceId: resourceId } as unknown as InboxEvent;
}

function setup(overrides: Partial<StoreChangeDeps> = {}) {
  const requests: Array<{ tenantId: string; areas: SyncArea[] | null }> = [];
  const archived: Array<{ tenantId: string; gid: string }> = [];
  const changed: Array<{ tenantId: string; area: string }> = [];
  const deps: StoreChangeDeps = {
    isLinked: async () => true,
    requestSoon: (tenantId, areas) => void requests.push({ tenantId, areas }),
    lock: async (_t, work) => work({ lost: () => false }),
    archiveDeleted: async (tenantId, gid) => {
      archived.push({ tenantId, gid });
      return "archive";
    },
    changed: (tenantId, area) => void changed.push({ tenantId, area }),
    ...overrides,
  };
  return { handle: storeChangeHandler(deps), requests, archived, changed };
}

describe("store-change inbox handler", () => {
  it("asks for a sync limited to the topic's steps", async () => {
    const s = setup();
    await s.handle(event("inventory_levels/update"));
    await s.handle(event("orders/updated"));
    await s.handle(event("products/create"));
    expect(s.requests).toEqual([
      { tenantId: A, areas: ["stock"] },
      { tenantId: A, areas: ["orders"] },
      { tenantId: A, areas: ["products", "costs", "stock"] },
    ]);
    expect(s.archived).toEqual([]);
  });

  it("an unknown topic asks for a full sync, never less", async () => {
    const s = setup();
    await s.handle(event("collections/update"));
    expect(s.requests).toEqual([{ tenantId: A, areas: null }]);
  });

  it("archives a deleted product at once and refreshes that business's product screens only", async () => {
    const s = setup();
    await s.handle(event("products/delete", "7001"));
    expect(s.archived).toEqual([{ tenantId: A, gid: "gid://shopify/Product/7001" }]);
    expect(s.changed).toEqual([{ tenantId: A, area: "products" }]);
    expect(s.requests).toEqual([]);
  });

  it("a delete Shopify still has, or one already archived, refreshes nothing", async () => {
    for (const result of ["still-in-shopify", "already-archived", "not-linked", "not-connected"] as const) {
      const s = setup({ archiveDeleted: async () => result });
      await s.handle(event("products/delete"));
      expect(s.changed).toEqual([]);
    }
  });

  it("a delete without a usable id falls back to a products sync", async () => {
    const s = setup();
    await s.handle(event("products/delete", null));
    await s.handle(event("products/delete", "not-an-id"));
    expect(s.archived).toEqual([]);
    expect(s.requests).toEqual([
      { tenantId: A, areas: ["products"] },
      { tenantId: A, areas: ["products"] },
    ]);
  });

  it("retries later while a sync holds the lock or the product sync is busy", async () => {
    const locked = setup({ lock: async () => null });
    await expect(locked.handle(event("products/delete"))).rejects.toBeInstanceOf(InboxRetryLater);
    const busy = setup({
      archiveDeleted: async () => {
        throw new ProductSyncBusyError("busy");
      },
    });
    await expect(busy.handle(event("products/delete"))).rejects.toBeInstanceOf(InboxRetryLater);
    expect(busy.changed).toEqual([]);
  });

  it("other failures (e.g. Shopify down) surface so the inbox retries with backoff", async () => {
    const s = setup({
      archiveDeleted: async () => {
        throw new Error("Shopify answered HTTP 503.");
      },
    });
    await expect(s.handle(event("products/delete"))).rejects.toThrow("503");
  });

  it("after an uninstall the delivery is done without reading or syncing anything", async () => {
    const s = setup({ isLinked: async (tenantId) => tenantId !== A });
    await s.handle(event("products/delete"));
    await s.handle(event("orders/updated"));
    expect(s.archived).toEqual([]);
    expect(s.requests).toEqual([]);
    // Another business with an active link is handled as usual.
    await s.handle(event("orders/updated", "1", B));
    expect(s.requests).toEqual([{ tenantId: B, areas: ["orders"] }]);
  });
});
