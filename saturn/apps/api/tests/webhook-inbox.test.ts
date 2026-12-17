import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerShopifyRoutes } from "../src/contexts/integration/integrations/shopify/routes";
import type { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import {
  bostaDeliveryId,
  inboxRetryDelayMs,
  shopifyDeliveryId,
  statusAfterInboxFailure,
} from "../src/contexts/integration/webhook-inbox/rules";
import type { InboxEventInput } from "../src/contexts/integration/webhook-inbox/types";

const TENANT = "00000000-0000-4000-8000-0000000000c3";

describe("webhook inbox rules (pure)", () => {
  it("uses Shopify's webhook id, and the body hash only when it is missing", () => {
    expect(shopifyDeliveryId("abc-123", "orders/create", "{}")).toBe("abc-123");
    const a = shopifyDeliveryId(undefined, "orders/create", '{"id":1}');
    expect(a).toMatch(/^body:/);
    expect(shopifyDeliveryId("", "orders/create", '{"id":1}')).toBe(a);
    expect(shopifyDeliveryId(undefined, "orders/create", '{"id":2}')).not.toBe(a);
  });

  it("derives the same Bosta id for the same parcel, state and time only", () => {
    const one = bostaDeliveryId({ trackingNumber: 123, state: 41, timeStamp: 1000 });
    expect(bostaDeliveryId({ trackingNumber: "123", state: "41", timeStamp: "1000" })).toBe(one);
    expect(bostaDeliveryId({ trackingNumber: 123, state: 45, timeStamp: 1000 })).not.toBe(one);
  });

  it("waits longer after each failure and gives up after eight", () => {
    expect(inboxRetryDelayMs(1, () => 0.5)).toBe(10_000);
    expect(inboxRetryDelayMs(3, () => 0.5)).toBe(120_000);
    expect(inboxRetryDelayMs(50, () => 0.5)).toBe(7_200_000);
    expect(statusAfterInboxFailure(7)).toBe("failed");
    expect(statusAfterInboxFailure(8)).toBe("dead");
  });
});

describe("Shopify order webhook with the inbox", () => {
  function appWith(verify: "ok" | "bad-signature") {
    const stored: Array<{ tenantId: string; input: InboxEventInput }> = [];
    const seen = new Set<string>();
    let kicks = 0;
    let imported = 0;
    const app = Fastify();
    app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
      (req as unknown as { rawBody: string }).rawBody = String(body);
      done(null, JSON.parse(String(body)));
    });
    registerShopifyRoutes(app, {
      service: {
        verifyWebhook: async () => verify,
        receiveStoreChange: async () =>
          verify === "ok" ? { kind: "sync", topic: "products/update" } : { kind: "bad-signature" },
        receiveWebhook: async () => {
          imported += 1;
          return { kind: "ignored", topic: "x" };
        },
      } as unknown as ShopifyService,
      requestAuth: { authenticate: async () => { throw new Error("no"); } } as never,
      audit: { record: async () => undefined } as never,
      inbox: {
        store: {
          enqueue: async (tenantId: string, input: InboxEventInput) => {
            const duplicate = seen.has(input.deliveryId);
            seen.add(input.deliveryId);
            if (!duplicate) stored.push({ tenantId, input });
            return { id: duplicate ? null : "11111111-1111-4111-8111-111111111111", duplicate };
          },
        },
        kick: () => {
          kicks += 1;
        },
      },
    });
    return { app, stored, counts: () => ({ kicks, imported }) };
  }
  const post = (app: ReturnType<typeof Fastify>, webhookId = "wh-1", topic = "orders/create") =>
    app.inject({
      method: "POST",
      url: `/v1/webhooks/shopify/${TENANT}/orders`,
      headers: { "content-type": "application/json", "x-shopify-topic": topic, "x-shopify-webhook-id": webhookId },
      payload: JSON.stringify({ id: 4242, name: "#1001" }),
    });

  it("stores a signed order once, answers at once, and never imports inside the request", async () => {
    const { app, stored, counts } = appWith("ok");
    const first = await post(app);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ok: true, queued: true, duplicate: false });
    const again = await post(app);
    expect(again.json()).toEqual({ ok: true, queued: true, duplicate: true });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.input).toMatchObject({ provider: "shopify", topic: "orders/create", deliveryId: "wh-1", externalResourceId: "4242" });
    expect(counts()).toEqual({ kicks: 1, imported: 0 });
  });

  it("refuses a bad signature and stores nothing", async () => {
    const { app, stored } = appWith("bad-signature");
    expect((await post(app)).statusCode).toBe(401);
    expect(stored).toHaveLength(0);
  });

  it("acknowledges other topics without storing them", async () => {
    const { app, stored } = appWith("ok");
    const res = await post(app, "wh-2", "orders/updated");
    expect(res.json()).toEqual({ ok: true, ignored: "orders/updated" });
    expect(stored).toHaveLength(0);
  });

  it("stores a store-change notice once (topic only, no body) instead of asking for a sync in the request", async () => {
    const { app, stored, counts } = appWith("ok");
    const send = () =>
      app.inject({
        method: "POST",
        url: `/v1/webhooks/shopify/${TENANT}/changes`,
        headers: { "content-type": "application/json", "x-shopify-topic": "products/update", "x-shopify-webhook-id": "ch-1" },
        payload: JSON.stringify({ id: 77, title: "x", email: "someone@example.test" }),
      });
    expect((await send()).json()).toEqual({ ok: true, sync: "soon" });
    expect((await send()).json()).toEqual({ ok: true, sync: "soon", duplicate: true });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.input).toMatchObject({ topic: "store-change", deliveryId: "ch-1", externalResourceId: "77", payload: { topic: "products/update" } });
    expect(counts().kicks).toBe(1);
  });
});
