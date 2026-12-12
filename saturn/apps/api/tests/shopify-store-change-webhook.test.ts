import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerShopifyRoutes } from "../src/contexts/integration/integrations/shopify/routes";
import { storeChangeTopic, type ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { CHANGE_TOPICS, changesWebhookUrl, ShopifyWebhookRegistrar } from "../src/contexts/integration/integrations/shopify/webhook-registration";

const TENANT = "00000000-0000-4000-8000-0000000000c1";

describe("storeChangeTopic", () => {
  it("syncs on product, stock, order and customer changes", () => {
    for (const topic of ["products/create", "products/update", "products/delete", "inventory_levels/update", "orders/updated", "customers/update", "refunds/create"]) {
      expect(storeChangeTopic(topic)).toBe(true);
    }
  });

  it("ignores topics the sync does not read", () => {
    for (const topic of ["app/uninstalled", "themes/publish", "shop/update", "", "productsx/create"]) {
      expect(storeChangeTopic(topic)).toBe(false);
    }
  });
});

describe("POST /v1/webhooks/shopify/:tenantId/changes", () => {
  function appWith(outcome: Awaited<ReturnType<ShopifyService["receiveStoreChange"]>>) {
    const app = Fastify();
    const synced: string[] = [];
    const service = { receiveStoreChange: async () => outcome } as unknown as ShopifyService;
    registerShopifyRoutes(app, {
      service,
      requestAuth: (async () => null) as never,
      audit: { record: async () => undefined } as never,
      onStoreChange: (tenantId) => synced.push(tenantId),
    });
    return { app, synced };
  }
  const post = (app: ReturnType<typeof Fastify>, tenant = TENANT) =>
    app.inject({ method: "POST", url: `/v1/webhooks/shopify/${tenant}/changes`, payload: { id: 1 } });

  it("asks for a sync when a signed store change arrives", async () => {
    const { app, synced } = appWith({ kind: "sync", topic: "products/create" });
    const res = await post(app);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, sync: "soon" });
    expect(synced).toEqual([TENANT]);
  });

  it("refuses a bad signature and starts nothing", async () => {
    const { app, synced } = appWith({ kind: "bad-signature" });
    expect((await post(app)).statusCode).toBe(401);
    expect(synced).toEqual([]);
  });

  it("acknowledges topics it doesn't use without syncing", async () => {
    const { app, synced } = appWith({ kind: "ignored", topic: "themes/publish" });
    const res = await post(app);
    expect(res.statusCode).toBe(200);
    expect(synced).toEqual([]);
  });

  it("answers 404 for a malformed business id", async () => {
    const { app } = appWith({ kind: "sync", topic: "products/create" });
    expect((await post(app, "not-a-uuid")).statusCode).toBe(404);
  });
});

describe("instant updates switch (registrar)", () => {
  function fakeShopify() {
    const subs: Array<{ id: string; topic: string; uri: string }> = [];
    let n = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
      let data: unknown;
      if (query.includes("webhookSubscriptionCreate")) {
        subs.push({ id: `gid://${++n}`, topic: variables.topic!, uri: variables.url! });
        data = { webhookSubscriptionCreate: { webhookSubscription: { id: "x" }, userErrors: [] } };
      } else if (query.includes("webhookSubscriptionDelete")) {
        subs.splice(subs.findIndex((s) => s.id === variables.id), 1);
        data = { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: variables.id, userErrors: [] } };
      } else {
        data = { webhookSubscriptions: { nodes: [...subs] } };
      }
      return new Response(JSON.stringify({ data }), { status: 200 });
    }) as unknown as typeof fetch;
    return { registrar: new ShopifyWebhookRegistrar({ getAccessToken: async () => "t" }, fetchImpl), subs };
  }
  const url = changesWebhookUrl("https://saturn.example.com/", TENANT);

  it("subscribes every change topic once, and removes them when turned off", async () => {
    const { registrar, subs } = fakeShopify();
    const on = await registrar.setInstantUpdates(TENANT, "x.myshopify.com", url, true);
    expect(on.enabled).toBe(true);
    expect(on.topics.sort()).toEqual([...CHANGE_TOPICS].sort());
    await registrar.setInstantUpdates(TENANT, "x.myshopify.com", url, true);
    expect(subs).toHaveLength(CHANGE_TOPICS.length);
    const off = await registrar.setInstantUpdates(TENANT, "x.myshopify.com", url, false);
    expect(off).toEqual({ enabled: false, topics: [], errors: [] });
    expect(subs).toHaveLength(0);
  });

  it("refuses a non-https address", async () => {
    const { registrar } = fakeShopify();
    const r = await registrar.setInstantUpdates(TENANT, "x.myshopify.com", "http://localhost/x", true);
    expect(r.enabled).toBe(false);
    expect(r.errors[0]).toMatch(/https/);
  });
});
