import { describe, expect, it } from "vitest";

import { orderWebhookUrl, ShopifyWebhookRegistrar } from "../src/contexts/integration/integrations/shopify/webhook-registration";

const TENANT = "11111111-1111-4111-8111-111111111111";
const URL_ = orderWebhookUrl("https://saturn.example.com/", TENANT);

/** A fake Shopify Admin GraphQL endpoint holding a list of subscriptions. */
function fakeShopify(initial: Array<{ id: string; callbackUrl: string }>) {
  const subs = [...initial];
  const calls: string[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
    let data: unknown;
    if (query.includes("webhookSubscriptionCreate")) {
      calls.push("create");
      // 2026-01: `uri` replaced the deprecated `callbackUrl` input.
      expect(query).toContain("uri: $url");
      expect(query).not.toContain("callbackUrl");
      subs.push({ id: `gid://${subs.length + 1}`, callbackUrl: variables.url! });
      data = { webhookSubscriptionCreate: { webhookSubscription: { id: "x" }, userErrors: [] } };
    } else if (query.includes("webhookSubscriptionDelete")) {
      calls.push("delete");
      subs.splice(subs.findIndex((s) => s.id === variables.id), 1);
      data = { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: variables.id, userErrors: [] } };
    } else {
      calls.push("list");
      expect(query).not.toContain("callbackUrl");
      data = {
        webhookSubscriptions: {
          nodes: subs.map((s) => ({ id: s.id, uri: s.callbackUrl })),
        },
      };
    }
    return new Response(JSON.stringify({ data }), { status: 200 });
  }) as unknown as typeof fetch;
  const registrar = new ShopifyWebhookRegistrar({ getAccessToken: async () => "token" }, fetchImpl);
  return { registrar, subs, calls };
}

describe("Shopify order webhook registration", () => {
  it("builds the per-business webhook address", () => {
    expect(URL_).toBe(`https://saturn.example.com/v1/webhooks/shopify/${TENANT}/orders`);
  });

  it("creates the webhook once and reuses an existing one", async () => {
    const { registrar, subs, calls } = fakeShopify([]);
    expect(await registrar.ensureOrderWebhook(TENANT, "s.myshopify.com", URL_)).toEqual({ registered: true, error: null });
    expect(await registrar.ensureOrderWebhook(TENANT, "s.myshopify.com", URL_)).toEqual({ registered: true, error: null });
    expect(subs).toHaveLength(1);
    expect(calls.filter((c) => c === "create")).toHaveLength(1);
  });

  it("refuses a non-https address without calling Shopify", async () => {
    const { registrar, calls } = fakeShopify([]);
    const r = await registrar.ensureOrderWebhook(TENANT, "s.myshopify.com", "http://localhost:3001/x");
    expect(r.registered).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("removes only SATURN's webhook on disconnect", async () => {
    const { registrar, subs } = fakeShopify([
      { id: "gid://1", callbackUrl: URL_ },
      { id: "gid://2", callbackUrl: "https://other-app.example.com/hook" },
    ]);
    expect(await registrar.removeOrderWebhook(TENANT, "s.myshopify.com", URL_)).toBe(1);
    expect(subs.map((s) => s.id)).toEqual(["gid://2"]);
  });

  it("reports Shopify failures instead of throwing", async () => {
    const registrar = new ShopifyWebhookRegistrar(
      { getAccessToken: async () => "token" },
      (async () => new Response("no", { status: 403 })) as unknown as typeof fetch,
    );
    const r = await registrar.ensureOrderWebhook(TENANT, "s.myshopify.com", URL_);
    expect(r).toEqual({ registered: false, error: "Shopify answered HTTP 403." });
    expect(await registrar.removeOrderWebhook(TENANT, "s.myshopify.com", URL_)).toBe(0);
  });
});
