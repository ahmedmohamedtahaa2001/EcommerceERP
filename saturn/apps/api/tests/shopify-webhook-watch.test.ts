import { describe, expect, it } from "vitest";

import { adoptedAddress, missingWebhooks, wantedWebhooks } from "../src/contexts/integration/integrations/shopify/webhook-watch";
import { ShopifyWebhookRegistrar } from "../src/contexts/integration/integrations/shopify/webhook-registration";
import { itemProblem } from "../src/contexts/integration/sync/item-problems";
import { isMutation, isWebhookOnly } from "../src/contexts/integration/integrations/shopify/write-guard";

const T = "11111111-1111-4111-8111-111111111111";
const BASE = "https://saturn.example.com";
const at = (topic: string, uri: string | null) => ({ topic, uri, apiVersion: "2026-07" });

describe("webhooks SATURN asked for", () => {
  it("counts one that points elsewhere as missing", () => {
    const wanted = wantedWebhooks(BASE, T, false);
    expect(wanted.map((w) => w.topic)).toEqual(["ORDERS_CREATE", "APP_UNINSTALLED"]);
    const found = [at("ORDERS_CREATE", `https://old.example.com/v1/webhooks/shopify/${T}/orders`), at("APP_UNINSTALLED", `${BASE}/v1/webhooks/shopify/${T}/app`)];
    expect(missingWebhooks(wanted, found).map((w) => w.topic)).toEqual(["ORDERS_CREATE"]);
    expect(wantedWebhooks(BASE, T, true)).toHaveLength(9);
  });

  it("learns the address of an older link only when there is exactly one", () => {
    const orders = at("ORDERS_CREATE", `${BASE}/v1/webhooks/shopify/${T}/orders`);
    expect(adoptedAddress(T, [orders])).toEqual({ baseUrl: BASE, changes: false });
    expect(adoptedAddress(T, [orders, at("ORDERS_UPDATED", `${BASE}/v1/webhooks/shopify/${T}/changes`)])).toEqual({ baseUrl: BASE, changes: true });
    expect(adoptedAddress(T, [orders, at("APP_UNINSTALLED", `https://b.example.com/v1/webhooks/shopify/${T}/app`)])).toBe("several");
    // Another business of the same store, plain http, and none at all.
    expect(adoptedAddress(T, [at("ORDERS_CREATE", `${BASE}/v1/webhooks/shopify/22222222-2222-4222-8222-222222222222/orders`), at("ORDERS_CREATE", `http://x/v1/webhooks/shopify/${T}/orders`), at("ORDERS_CREATE", null)])).toBeNull();
  });

  it("reads every page, and prefers an error to half a list", async () => {
    const pages = (next: (cursor: string | null) => string | null) => {
      const documents: string[] = [];
      const fetchImpl = (async (_: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: { cursor: string | null } };
        documents.push(query);
        const after = next(variables.cursor);
        return new Response(JSON.stringify({ data: { webhookSubscriptions: { pageInfo: { hasNextPage: after !== null, endCursor: after || null }, nodes: [{ id: "1", topic: "ORDERS_CREATE", uri: variables.cursor ?? "first", apiVersion: { handle: "2026-07" } }] } } }));
      }) as unknown as typeof fetch;
      return { registrar: new ShopifyWebhookRegistrar({ getAccessToken: async () => "t" }, fetchImpl), documents };
    };
    const two = pages((c) => (c === null ? "a" : null));
    expect((await two.registrar.subscriptions(T, "s.myshopify.com")).map((s) => s.uri)).toEqual(["first", "a"]);
    expect(two.documents.every((d) => !isMutation(d))).toBe(true);
    await expect(pages(() => "same").registrar.subscriptions(T, "s")).rejects.toThrow("read to the end");
    await expect(pages(() => "").registrar.subscriptions(T, "s")).rejects.toThrow("read to the end");
  });

  it("asks Shopify only with a document the write guard lets through", async () => {
    let asked = "";
    const registrar = new ShopifyWebhookRegistrar({ getAccessToken: async () => "t" }, (async (_: string, init: RequestInit) => {
      asked = (JSON.parse(String(init.body)) as { query: string }).query;
      return new Response(JSON.stringify({ data: { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ message: "Address is taken" }] } } }));
    }) as unknown as typeof fetch);
    expect(await registrar.subscribe(T, "s", "ORDERS_CREATE", `${BASE}/x`)).toBe("Address is taken");
    expect(isWebhookOnly(asked)).toBe(true);
  });
});

describe("why one record failed", () => {
  const pg = Object.assign(new Error('duplicate key value violates unique constraint "x" Key (phone)=(+201)'), { code: "23505", constraint: "customers_phone_key" });
  it.each([
    [pg, false, "data"],
    [Object.assign(new Error("deadlock"), { code: "40P01" }), false, "temporary"],
    [Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }), false, "temporary"],
    [Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }), true, "unclear"],
    [new Error("Shopify answered HTTP 502."), true, "unclear"],
    [new Error("Shopify answered HTTP 429."), true, "temporary"],
    [Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }), true, "temporary"],
    [new Error("Phone has already been taken"), true, "data"],
    [null, false, "data"],
  ])("%s (wrote: %s) is %s", (error, wrote, kind) => {
    expect(itemProblem(error, wrote).kind).toBe(kind);
  });
  it("keeps no customer data out of a database error", () => {
    expect(itemProblem(pg).error).toBe("Refused by the database (customers_phone_key).");
  });
});
