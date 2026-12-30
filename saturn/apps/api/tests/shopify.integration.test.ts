import { OperixPool } from "../src/infrastructure/supabase/pool";
import { createHmac, randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { Client} from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import {
  decimalToMinor,
  mapShopifyOrder,
  NO_ADDRESS,
  orderLineItems,
  ShopifyMappingError,
  verifyShopifyHmac,
  type ShopifyOrderPayload,
} from "../src/contexts/integration/integrations/shopify/inbound";
import { normalizePhone } from "@saturn/shared";
import {
  normalizeShopDomain,
  ShopifyService,
  ShopifySettingsError,
} from "../src/contexts/integration/integrations/shopify/service";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { FakeAuditWriter } from "./fakes";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const tenantId = "00000000-0000-4000-8000-00000000c501";
const otherTenantId = "00000000-0000-4000-8000-00000000c502";
const SHOP = "test-store.myshopify.com";
const SECRET = "shpss_test_secret";
const SKU = "SHOPIFY-TEST-SKU";

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: 5550001,
    name: "#1001",
    currency: "EGP",
    financial_status: "pending",
    line_items: [{ sku: SKU, title: "Shirt", quantity: 2, price: "149.50" }],
    shipping_address: {
      first_name: "Mona",
      last_name: "Ali",
      address1: "12 Tahrir St",
      address2: "Floor 3",
      city: "Nasr City",
      province: "Cairo",
      phone: "+20 101 234 5678",
    },
    ...overrides,
  };
}

function sign(body: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body, "utf8").digest("base64");
}

describe("Shopify order mapping", () => {
  it("reads phone, name and address from the shipping address and converts prices exactly", () => {
    const mapped = mapShopifyOrder(order());
    expect(mapped.customer).toEqual({
      phone: "+20 101 234 5678",
      fullName: "Mona Ali",
    });
    expect(mapped.address).toEqual({
      line1: "12 Tahrir St",
      line2: "Floor 3",
      city: "Nasr City",
      governorate: "Cairo",
    });
    expect(mapped.lines).toEqual([
      { sku: SKU, quantity: 2, unitPriceMinor: 14950, currency: "EGP" },
    ]);
    expect(mapped.payment.method).toBe("cod");
    expect(
      mapShopifyOrder(order({ financial_status: "paid" })).payment.method,
    ).toBe("prepaid");
  });

  it("keeps a valid customer email, lower-cased, and drops an invalid one", () => {
    expect(
      mapShopifyOrder(order({ email: " Mona.Ali@Example.com " })).customer.email,
    ).toBe("mona.ali@example.com");
    expect(mapShopifyOrder(order({ email: "not-an-email" })).customer.email).toBeUndefined();
    expect(mapShopifyOrder(order({ email: null })).customer.email).toBeUndefined();
  });

  it("falls back to the order's phone and explains what is missing", () => {
    const noShippingPhone = order({
      phone: "01012345678",
      shipping_address: { ...order().shipping_address, phone: null },
    });
    expect(mapShopifyOrder(noShippingPhone).customer.phone).toBe("01012345678");

    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { shipping_address: { ...order().shipping_address, phone: null } },
        "shopify-missing-phone",
      ],
      [{ shipping_address: null }, "shopify-missing-phone"],
      [{ line_items: [] }, "shopify-no-items"],
      // Never assumed: an order without a currency is refused and listed.
      [{ currency: null }, "shopify-no-currency"],
    ];
    for (const [overrides, code] of cases) {
      try {
        mapShopifyOrder(order(overrides));
        expect.unreachable(`expected ${code}`);
      } catch (error) {
        expect(error).toBeInstanceOf(ShopifyMappingError);
        expect((error as ShopifyMappingError).code).toBe(code);
      }
    }
  });

  it("files a line with no SKU under a stable stand-in SKU", () => {
    const noSku = { line_items: [{ sku: "", title: "Gift card", quantity: 1, price: "10.00" }] };
    const a = mapShopifyOrder(order(noSku)).lines[0]!.sku;
    expect(a).toMatch(/^NOSKU-[0-9a-f]{10}$/);
    expect(mapShopifyOrder(order(noSku)).lines[0]!.sku).toBe(a);
    expect(orderLineItems(order(noSku) as ShopifyOrderPayload)).toEqual([
      { sku: a, title: "Gift card", priceMinor: 1000, currency: "EGP" },
    ]);
  });

  it("uses the first valid phone, in Arabic digits too", () => {
    const o = order({
      shipping_address: { ...order().shipping_address, phone: "123" },
      phone: "٠١٠١٢٣٤٥٦٧٨",
    });
    expect(mapShopifyOrder(o).customer.phone).toBe("٠١٠١٢٣٤٥٦٧٨");
    expect(normalizePhone("٠١٠١٢٣٤٥٦٧٨")).toBe("+201012345678");
    expect(normalizePhone("+20 010 1234 5678")).toBe("+201012345678");
  });

  it("keeps Shopify's own money: discounts, shipping, tax and refunds", () => {
    const o = order({
      current_subtotal_price: "300.00",
      current_total_discounts: "50.00",
      current_total_tax: "0.00",
      current_total_price: "310.00",
      total_shipping_price_set: { shop_money: { amount: "60.00" } },
    });
    expect(mapShopifyOrder(o).amounts).toEqual({
      subtotalMinor: 30000,
      discountMinor: 5000,
      shippingMinor: 6000,
      taxMinor: 0,
      totalMinor: 31000,
    });
    expect(mapShopifyOrder(order()).amounts).toBeUndefined();
    // a 525,000,000 EGP (test/mistyped) order does not fit: lines are used instead
    expect(mapShopifyOrder(order({ current_total_price: "525000000.00" })).amounts).toBeUndefined();
  });

  it("falls back to the billing address, and imports an order with no address at all", () => {
    const billing = { ...order().shipping_address, address1: "5 Tahrir St", province: "Giza" };
    const fromBilling = mapShopifyOrder(order({ shipping_address: { ...order().shipping_address, address1: "" }, billing_address: billing }));
    expect(fromBilling.address).toMatchObject({ line1: "5 Tahrir St", governorate: "Giza" });
    const none = mapShopifyOrder(order({ shipping_address: null, phone: "01012345678" }));
    expect(none.address).toMatchObject({ line1: NO_ADDRESS, governorate: NO_ADDRESS });
  });

  it("parses prices without floating point", () => {
    expect(decimalToMinor("0.10")).toBe(10);
    expect(decimalToMinor("19.99")).toBe(1999);
    expect(decimalToMinor("150")).toBe(15000);
    expect(decimalToMinor("1.5")).toBe(150);
    expect(() => decimalToMinor("abc")).toThrow(ShopifyMappingError);
  });

  it("accepts only the exact body signed with the right secret", () => {
    const body = JSON.stringify(order());
    expect(verifyShopifyHmac(SECRET, body, sign(body))).toBe(true);
    expect(verifyShopifyHmac(SECRET, body + " ", sign(body))).toBe(false);
    expect(verifyShopifyHmac(SECRET, body, sign(body, "other"))).toBe(false);
    expect(verifyShopifyHmac(SECRET, body, undefined)).toBe(false);
    expect(verifyShopifyHmac(SECRET, body, "short")).toBe(false);
  });

  it("normalizes the store address", () => {
    expect(normalizeShopDomain("https://Test-Store.myshopify.com/admin")).toBe(
      SHOP,
    );
    expect(() => normalizeShopDomain("example.com")).toThrow(
      ShopifySettingsError,
    );
  });
});

describe.skipIf(!runDbTests)("Shopify webhook against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const orders = new OrderService({
    store: new PgOrderStore(pool),
    variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
    events: new PgOrderEventStore(pool),
  });
  const service = new ShopifyService(pool, orders);
  let app: FastifyInstance;
  let productId: string;

  async function cleanup() {
    for (const t of [tenantId, otherTenantId]) {
      for (const table of [
        "shopify_order_imports",
        "shopify_connections",
        "order_lines",
        "payments",
        "orders",
        "order_number_counters",
        "addresses",
        "customers",
        "variants",
        "products",
      ]) {
        await client.query(`delete from ${table} where organization_id = $1`, [t]);
      }
    }
  }

  function post(
    body: string,
    headers: Record<string, string> = {},
    tenant = tenantId,
  ) {
    return app.inject({
      method: "POST",
      url: `/v1/webhooks/shopify/${tenant}/orders`,
      headers: {
        "content-type": "application/json",
        "x-shopify-hmac-sha256": sign(body),
        "x-shopify-shop-domain": SHOP,
        "x-shopify-topic": "orders/create",
        ...headers,
      },
      payload: body,
    });
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    for (const [id, slug] of [
      [tenantId, "shopify-test"],
      [otherTenantId, "shopify-other"],
    ]) {
      await client.query("delete from organizations where id = $1", [id]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1, $2, $2)",
        [id, slug],
      );
    }
    productId = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'قميص', 'Shirt')`,
      [productId, tenantId],
    );
    app = buildApp({
      logger: false,
      shopify: service,
      audit: new FakeAuditWriter(),
    });
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantId,
      otherTenantId,
    ]);
    await client.end();
    await pool.end();
  });

  it("refuses everything until a store is connected, and needs a secret to connect", async () => {
    expect((await post(JSON.stringify(order()))).statusCode).toBe(404);
    await expect(
      service.saveConnection(tenantId, { shopDomain: SHOP }),
    ).rejects.toBeInstanceOf(ShopifySettingsError);
    const saved = await service.saveConnection(tenantId, {
      shopDomain: "https://TEST-STORE.myshopify.com",
      webhookSecret: SECRET,
    });
    expect(saved).toMatchObject({
      shopDomain: SHOP,
      active: true,
      hasWebhookSecret: true,
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET);
  });

  it("rejects a bad signature, a tampered body and a different store", async () => {
    const body = JSON.stringify(order());
    expect(
      (await post(body, { "x-shopify-hmac-sha256": sign(body, "wrong") }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await post(body.replace("149.50", "1.00"), {
          "x-shopify-hmac-sha256": sign(body),
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await post(body, { "x-shopify-shop-domain": "evil.myshopify.com" }))
        .statusCode,
    ).toBe(401);
    expect((await post(body, {}, otherTenantId)).statusCode).toBe(404);
  });

  it("imports an order with an unknown SKU, filing it under an archived placeholder product", async () => {
    const body = JSON.stringify(order());
    const res = await post(body);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, status: "imported" });

    const created = await client.query(
      `select channel, external_order_id from orders where id = $1`,
      [res.json().orderId],
    );
    expect(created.rows[0]).toEqual({
      channel: "shopify",
      external_order_id: "5550001",
    });

    const placeholder = await client.query(
      `select p.status, p.tags, v.price_minor from variants v join products p on p.id = v.product_id
        where v.organization_id = $1 and v.sku = $2`,
      [tenantId, SKU],
    );
    expect(placeholder.rows[0]).toMatchObject({
      status: "archived",
      tags: ["shopify-order-only"],
      price_minor: 14950,
    });

    const note = await client.query(
      `select note from order_events where order_id = $1 and note is not null`,
      [res.json().orderId],
    );
    expect(note.rows[0]?.note).toContain(`Needs product link: Shirt (${SKU})`);
  });

  it("creates the order once even when Shopify delivers it again", async () => {
    const body = JSON.stringify(order({ id: 5550002, name: "#1002" }));
    const first = await post(body);
    const second = await post(body);
    expect(first.json()).toMatchObject({ status: "imported" });
    expect(second.json().orderId).toBe(first.json().orderId);
    const count = await client.query(
      `select count(*)::int as n from orders where organization_id = $1 and external_order_id = '5550002'`,
      [tenantId],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("acknowledges topics it doesn't handle without creating anything", async () => {
    const body = JSON.stringify(order({ id: 5550003 }));
    const res = await post(body, { "x-shopify-topic": "orders/updated" });
    expect(res.json()).toEqual({ ok: true, ignored: "orders/updated" });
    expect(
      (await service.listImports(tenantId)).some(
        (i) => i.shopifyOrderId === "5550003",
      ),
    ).toBe(false);
  });

  it("keeps the saved secret when only the address changes, and stops accepting orders when disconnected", async () => {
    await service.saveConnection(tenantId, { shopDomain: SHOP, active: true });
    const body = JSON.stringify(order({ id: 5550004 }));
    expect((await post(body)).statusCode).toBe(200);

    expect(await service.deleteConnection(tenantId)).toBe(true);
    expect(
      (await post(JSON.stringify(order({ id: 5550005 })))).statusCode,
    ).toBe(404);
  });

  it("accepts webhooks SATURN registered, signed with the app's client secret", async () => {
    // An app link with no webhook secret of its own (written directly: the
    // live credential check needs Shopify).
    await client.query(
      `insert into shopify_connections
         (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, $2, '', true, 'dev_dashboard', 'client-id', 'app-client-secret')`,
      [otherTenantId, SHOP],
    );
    const body = JSON.stringify(order({ id: 5550099 }));
    const topic = { "x-shopify-topic": "orders/updated" };
    const signed = await post(body, { ...topic, "x-shopify-hmac-sha256": sign(body, "app-client-secret") }, otherTenantId);
    expect(signed.json()).toEqual({ ok: true, ignored: "orders/updated" });
    const forged = await post(body, { ...topic, "x-shopify-hmac-sha256": sign(body, "") }, otherTenantId);
    expect(forged.statusCode).toBe(401);
    await client.query("delete from shopify_connections where organization_id = $1", [otherTenantId]);
  });

  describe("held orders", () => {
    const failing = (id: number, extra: object = {}) =>
      order({ id, name: `#H${id}`, phone: null, customer: null, billing_address: null, shipping_address: null, ...extra });
    const fixed = (id: number, extra: object = {}) => order({ id, name: `#H${id}`, ...extra });
    const held = async () => (await service.listHeld(tenantId)).imports.find((i) => i.shopifyOrderName?.startsWith("#H"));
    beforeEach(async () => {
      await client.query("delete from shopify_order_imports where organization_id = $1 and shopify_order_name like '#H%' and status = 'failed'", [tenantId]);
    });

    it("lists what did not enter, with its number, and drops it once imported", async () => {
      await service.importPayload(tenantId, failing(7001));
      expect(await held()).toMatchObject({ shopifyOrderName: "#H7001", errorCode: "shopify-missing-phone", orderId: null });
      expect((await service.listHeld(tenantId)).total).toBe(1);
      expect(await service.listHeld(otherTenantId)).toEqual({ imports: [], total: 0 });
    });

    it("keeps the copy corrected in Shopify, so a later try uses it", async () => {
      const first = await service.importPayload(tenantId, failing(7002));
      // Corrected once, still without items: held for another reason now.
      await service.importPayload(tenantId, fixed(7002, { line_items: [] }));
      // The retry button reads the kept copy: the phone is there now.
      expect(await service.retryImport(tenantId, first.id)).toMatchObject({ status: "failed", errorCode: "shopify-no-items", attempts: 2 });
      expect((await service.importPayload(tenantId, fixed(7002))).status).toBe("imported");
      expect((await service.listHeld(tenantId)).total).toBe(0);
    });

    it("an amount too large to store is that order's reason, not an error that stops the rest", async () => {
      const huge = { ...fixed(7050), line_items: [{ ...fixed(7050).line_items![0]!, price: "99999999999.00" }] };
      const result = await service.importPayload(tenantId, huge as never);
      expect(result).toMatchObject({ status: "failed", errorCode: "shopify-bad-value" });
    });

    it("an older copy arriving late does not replace a corrected one", async () => {
      await service.importPayload(tenantId, fixed(7003, { line_items: [], updated_at: "2026-12-30T10:00:00Z" }));
      await service.importPayload(tenantId, failing(7003, { updated_at: "2026-12-30T09:00:00Z" }));
      expect(await held()).toMatchObject({ errorCode: "shopify-no-items" });
    });

    it("a slow failing try cannot undo an import that finished meanwhile", async () => {
      const slow = new ShopifyService(pool, {
        createOrder: async () => {
          expect((await service.importPayload(tenantId, fixed(7004))).status).toBe("imported");
          throw new ShopifyMappingError("shopify-no-items", "late");
        },
      } as unknown as OrderService);
      const result = await slow.importPayload(tenantId, fixed(7004));
      expect(result).toMatchObject({ status: "imported", errorCode: null });
      expect(result.orderId).not.toBeNull();
    });

    it("links the order an interrupted try had already created, though Shopify changed it since", async () => {
      const done = await service.importPayload(tenantId, fixed(7005));
      await client.query("update shopify_order_imports set status = 'failed', order_id = null where id = $1", [done.id]);
      const again = await service.importPayload(tenantId, fixed(7005, { shipping_address: { ...order().shipping_address, address1: "Another street 9" } }));
      expect(again).toMatchObject({ status: "imported", orderId: done.orderId });
    });

    it("does not count an order that is being imported this minute", async () => {
      await service.importPayload(tenantId, failing(7006));
      await client.query("update shopify_order_imports set error_code = null, error_detail = null where shopify_order_name = '#H7006' and organization_id = $1", [tenantId]);
      expect((await service.listHeld(tenantId)).total).toBe(0);
      await client.query("update shopify_order_imports set updated_at = now() - interval '10 minutes' where shopify_order_name = '#H7006' and organization_id = $1", [tenantId]);
      expect((await service.listHeld(tenantId)).total).toBe(1);
    });

    it("never repeats the customer's number in the reason", async () => {
      await service.importPayload(tenantId, failing(7007, { phone: "0555123" }));
      const item = await held();
      expect(item?.errorDetail).toContain("customer.phone");
      expect(item?.errorDetail).not.toContain("555123");
    });
  });

  it("never shows one business another's imports", async () => {
    expect(await service.listImports(otherTenantId)).toEqual([]);
  });
});
