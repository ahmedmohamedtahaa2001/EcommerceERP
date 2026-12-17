import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerShopifyRoutes } from "../src/contexts/integration/integrations/shopify/routes";
import type { ShopifyOrderBackfill } from "../src/contexts/integration/integrations/shopify/order-backfill";
import type { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import type { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { currentUserId, runWithUser } from "../src/infrastructure/supabase/request-context";

const TENANT = "00000000-0000-4000-8000-0000000000c2";
const USER = "00000000-0000-4000-8000-0000000000d2";

/**
 * A pull from Shopify started by a person must run as the server: the DB
 * triggers queue a write back to Shopify whenever a session user is set, so a
 * pull in the person's context would send Shopify's own data back (echo).
 */
describe("manual Shopify pulls run without the person's session", () => {
  function appRecording() {
    const seen: Record<string, string | null> = {};
    const app = Fastify();
    registerShopifyRoutes(app, {
      service: {
        retryImport: async () => {
          seen.retry = currentUserId();
          return { id: "x" };
        },
      } as unknown as ShopifyService,
      requestAuth: {
        authenticate: async () => ({
          kind: "apiKey",
          apiKey: { id: "k", tenantId: TENANT, scopes: ["orders:write", "products:write"] },
        }),
      } as never,
      audit: { record: async () => undefined } as never,
      orderBackfill: {
        run: async () => {
          seen.backfill = currentUserId();
          return { imported: 0 };
        },
      } as unknown as ShopifyOrderBackfill,
      productSync: {
        runFullSync: async () => {
          seen.products = currentUserId();
          return { runId: "r", status: "ok", fetched: 0, error: null };
        },
      } as unknown as ShopifyProductSync,
    });
    return { app, seen };
  }

  it("order import, product sync and import retry see no session user", async () => {
    const { app, seen } = appRecording();
    await runWithUser(USER, async () => {
      expect(currentUserId()).toBe(USER);
      for (const url of [
        "/v1/integrations/shopify/orders/backfill",
        "/v1/integrations/shopify/product-sync",
        "/v1/integrations/shopify/imports/00000000-0000-4000-8000-0000000000e2/retry",
      ]) {
        const res = await app.inject({ method: "POST", url });
        expect(res.statusCode, url).toBe(200);
      }
    });
    expect(seen).toEqual({ backfill: null, products: null, retry: null });
  });
});
