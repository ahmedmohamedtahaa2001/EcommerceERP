import { resolveGovernorate } from "@saturn/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ShopifyOrderEdits } from "../src/contexts/integration/integrations/shopify/order-edits";
import { addressHash, ShopifyOrderLink } from "../src/contexts/integration/integrations/shopify/order-link";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import type { ShopifyOrderPayload } from "../src/contexts/integration/integrations/shopify/inbound";
import { OrderEditService } from "../src/contexts/sales/orders/edit-service";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { orderWorld, type OrderWorld } from "./helpers/order-world";

/** An order and its store. The store is an imitation; nothing leaves this computer. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("an order and its store", () => {
  let w: OrderWorld;
  let shopify: ShopifyService;
  let link: ShopifyOrderLink;
  let person = "";
  let next = 7000;
  beforeAll(async () => {
    w = await orderWorld("00000000-0000-4000-8000-00000000c003");
    const orders = new OrderService({ store: w.store, variants: w.validationDeps.variants as never, businessCurrency: async () => "EGP", events: new PgOrderEventStore(w.pool) });
    shopify = new ShopifyService(w.pool, orders);
    link = new ShopifyOrderLink(w.pool);
    person = await addTestMember(w.client, w.orgId, "owner");
    await w.client.query("insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type) values ($1, 'invented.myshopify.com', '', true, 'client_credentials')", [w.orgId]);
  });
  afterAll(async () => { await removeTestMembers(w.client); await w.close(); });

  const item = (sku: string | null, over: Record<string, unknown> = {}) => ({ sku, title: sku ?? "No code", quantity: 1, price: "10.00", ...over });
  const order = (items: ReturnType<typeof item>[], over: Partial<ShopifyOrderPayload> = {}): ShopifyOrderPayload => ({
    id: (next += 1), name: `#${next}`, currency: "EGP", phone: `010${next}0000`.slice(0, 11), financial_status: "pending", line_items: items as never,
    shipping_address: { first_name: "Mona", address1: "1 Nile St", city: "Cairo", province: "Cairo", phone: null }, ...over,
  });
  const enter = async (payload: ShopifyOrderPayload) => (await shopify.importPayload(w.orgId, payload)).orderId!;
  const lines = async (id: string) =>
    (await w.client.query<{ sku: string; quantity: number }>("select sku, quantity from order_lines where order_id = $1 order by sku", [id])).rows.map((l) => `${l.quantity} ${l.sku}`);
  const problems = async (id: string) =>
    (await w.client.query<{ r: string }>("select reason_code as r from exceptions where order_id = $1 and status = 'open' order by 1", [id])).rows.map((p) => p.r);
  const linked = (variant: string, storeId: string) =>
    w.client.query("insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, synced_at) values ($1, $2, $3, now())", [w.orgId, variant, `gid://shopify/ProductVariant/${storeId}`]);

  describe("which product an item is", () => {
    it("goes by the store's product id, also when the SKU is missing or was renamed", async () => {
      await linked(await w.product("KNOWN-NEW"), "501");
      const id = await enter(order([item(null, { variant_id: 501 }), item("KNOWN-OLD", { variant_id: "501" })]));
      expect(await lines(id)).toEqual(["1 KNOWN-NEW", "1 KNOWN-NEW"]);
      expect((await w.client.query("select 1 from products where organization_id = $1 and tags ? 'shopify-order-only'", [w.orgId])).rowCount).toBe(0);
    });

    it("keeps an order with one unknown item, says which, and takes the product a person chooses", async () => {
      const real = await w.product("REAL-1");
      const unknown = item("GONE-1", { title: "Blue shirt" });
      const payload = order([item("REAL-1"), unknown]);
      const id = await enter(payload);
      expect(await lines(id)).toEqual(["1 GONE-1", "1 REAL-1"]);
      expect((await w.validation.validate(w.orgId, id, w.locationId, null)).reasonCode).toBe("PRODUCT_NOT_ACTIVE");
      await expect(link.matchProduct(w.orgId, { sku: "REAL-1", variantId: real }, person)).rejects.toMatchObject({ statusCode: 404 });

      expect(await link.matchProduct(w.orgId, { sku: "GONE-1", variantId: real }, person)).toMatchObject({ sku: "REAL-1", orders: [{ id }] });
      expect((await w.validation.validate(w.orgId, id, w.locationId, null)).status).toBe("validated");
      expect(await w.stock("REAL-1")).toEqual([20, 2]);
      // What the store sent stays as it was; the next one is right from the start, and no second product is made.
      expect((await w.client.query("select payload -> 'line_items' -> 1 ->> 'sku' as sku from shopify_order_imports where order_id = $1", [id])).rows[0]).toEqual({ sku: "GONE-1" });
      expect(await lines(await enter(order([unknown])))).toEqual(["1 REAL-1"]);
      expect((await w.client.query("select 1 from variants where organization_id = $1 and sku = 'GONE-1'", [w.orgId])).rowCount).toBe(1);
      // Read again from the store: the same order, no difference.
      expect((await shopify.refreshImported(w.orgId, id, payload)).lines).toBe("same");
      expect(await problems(id)).toEqual([]);
      // Matching is not the person's edit of the order: nothing goes to the store.
      expect((await link.view(w.orgId, id))!.edits).toEqual([]);
    });
  });

  describe("items without a SKU share a title over all sizes", () => {
    const size = (variant: number | null, name: string, over: Record<string, unknown> = {}) => item(null, { title: "Linen shirt", variant_id: variant, variant_title: name, ...over });
    it("a match counts for the size it was made for, and never for another", async () => {
      const medium = await w.product("LINEN-M");
      const large = await w.product("LINEN-L");
      const both = await enter(order([size(801, "M"), size(802, "L")]));
      const unlisted = (await link.view(w.orgId, both))!.items;
      expect(unlisted.map((i) => [i.title, i.size, i.item, i.matchedTo])).toEqual([["Linen shirt", "M", "801", null], ["Linen shirt", "L", "802", null]]);
      const sku = unlisted[0]!.sku;
      await expect(link.matchProduct(w.orgId, { sku, variantId: medium }, person)).rejects.toMatchObject({ code: "which-item" });
      await expect(link.matchProduct(w.orgId, { sku, variantId: medium, orderId: both }, person)).rejects.toMatchObject({ code: "which-item" });
      await link.matchProduct(w.orgId, { sku, variantId: medium, orderId: both, item: "801" }, person);
      expect(await lines(both)).toEqual(["1 LINEN-M", `1 ${sku}`]);
      expect(await lines(await enter(order([size(802, "L")])))).toEqual([`1 ${sku}`]);
      expect(await lines(await enter(order([size(801, "M")])))).toEqual(["1 LINEN-M"]);
      // Corrected twice: the other size, alike in number and price, stays what it is.
      await link.matchProduct(w.orgId, { sku, variantId: await w.product("LINEN-M2"), orderId: both, item: "801" }, person);
      expect(await lines(both)).toEqual(["1 LINEN-M2", `1 ${sku}`]);
      await link.matchProduct(w.orgId, { sku, variantId: medium, orderId: both, item: "801" }, person);
      await link.matchProduct(w.orgId, { sku, variantId: large, orderId: both, item: "802" }, person);
      expect(await lines(both)).toEqual(["1 LINEN-L", "1 LINEN-M"]);
    });

    it("a copy from before sizes were read is read again first, and no later reading undoes a match", async () => {
      const [m, l] = [await w.product("OLDCOPY-M"), await w.product("OLDCOPY-L")];
      const old = () => item(null, { title: "Old copy shirt" });
      const now = (ids: boolean) => [["811", "M"], ["812", "L"]].map(([id, name]) => item(null, { title: "Old copy shirt", variant_title: name, variant_id: ids ? id : null }));
      const payload = order([old(), old()]);
      const id = await enter(payload);
      const sku = (await link.view(w.orgId, id))!.items[0]!.sku;
      await expect(link.matchProduct(w.orgId, { sku, variantId: m, orderId: id, item: "" }, person)).rejects.toMatchObject({ code: "size-not-read" });
      expect((await w.client.query("select facts_checked_at as at from shopify_order_imports where order_id = $1", [id])).rows[0].at).toBeNull();
      const read = async (ids: boolean) => { const r = await shopify.refreshImported(w.orgId, id, { ...payload, line_items: now(ids) as never }); return [r.lines, ...(await lines(id))]; };
      expect(await read(true)).toEqual(["same", `1 ${sku}`, `1 ${sku}`]);
      expect((await link.view(w.orgId, id))!.items.map((i) => i.item)).toEqual(["811", "812"]);
      await link.matchProduct(w.orgId, { sku, variantId: m, orderId: id, item: "811" }, person);
      await link.matchProduct(w.orgId, { sku, variantId: l, orderId: id, item: "812" }, person);
      // With the product ids, without them (Shopify may refuse them), and with them again.
      for (const ids of [true, false, true]) expect(await read(ids)).toEqual(["same", "1 OLDCOPY-L", "1 OLDCOPY-M"]);
      // A new order without the id, or another product with the same name and size: a person says, nobody guesses.
      const bare = await enter(order([now(false)[1]!]));
      expect(await lines(bare)).toEqual([`1 ${sku}`]);
      expect(await lines(await enter(order([item(null, { title: "Old copy shirt", variant_title: "L", variant_id: 999 })])))).toEqual([`1 ${sku}`]);
    });

    it("an item matched without a product id keeps its product when the id is there again", async () => {
      const p = await w.product("NOID-P");
      const now = (variant_id: number | null, size = "M") => item(null, { title: "No id shirt", variant_id, variant_title: size });
      const first = await enter(order([now(null)]));
      const sku = (await link.view(w.orgId, first))!.items[0]!.sku;
      await link.matchProduct(w.orgId, { sku, variantId: p, orderId: first, item: "title:m" }, person);
      const payload = order([now(861)]);
      const id = await enter(payload);
      await w.validation.validate(w.orgId, id, w.locationId, null);
      await w.lifecycle.transition(w.orgId, id, "on_hold", null);
      const other = await enter(order([now(862, "Medium")]));
      await link.matchProduct(w.orgId, { sku, variantId: p, orderId: other, item: "862" }, person);
      expect((await shopify.refreshImported(w.orgId, id, payload)).lines).toBe("same");
      expect(await lines(id)).toEqual(["1 NOID-P"]);
      expect(await w.stock("NOID-P")).toEqual([20, 1]);
    });

    it("an order whose number was changed here by hand is left alone by a match", async () => {
      const [m, l] = [await w.product("HAND-M"), await w.product("HAND-L")];
      const id = await enter(order([item(null, { title: "Hand shirt", variant_id: 871, variant_title: "M" }), item(null, { title: "Hand shirt", variant_id: 872, variant_title: "L" })]));
      const sku = (await link.view(w.orgId, id))!.items[0]!.sku;
      await runWithUser(person, () => new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku, quantity: 1 }] }));
      expect((await link.matchProduct(w.orgId, { sku, variantId: m, orderId: id, item: "871" }, person)).orders).toEqual([]);
      expect((await link.matchProduct(w.orgId, { sku, variantId: l, orderId: id, item: "872" }, person)).orders).toEqual([]);
      expect(await lines(id)).toEqual([`1 ${sku}`]);
      await w.client.query("delete from shopify_pending_writes where entity_id = $1", [id]);
    });

    it("keeps linked sizes when the store leaves out the product ids", async () => {
      await linked(await w.product("LINKED-M"), "821"); await linked(await w.product("LINKED-L"), "822");
      const now = (ids: boolean) => [[821, "M"], [822, "L"]].map(([id, name]) => item(null, { title: "Linked shirt", variant_title: name, variant_id: ids ? id : null }));
      const payload = order(now(true));
      const id = await enter(payload);
      await w.client.query("update orders set status = 'confirmed' where id = $1", [id]);
      expect((await shopify.refreshImported(w.orgId, id, { ...payload, line_items: now(false) as never })).lines).toBe("same");
      expect(await lines(id)).toEqual(["1 LINKED-L", "1 LINKED-M"]);
      expect(await problems(id)).toEqual([]);
    });

    it("a wrong match is corrected, on the orders that still wait too", async () => {
      await w.product("WRONG-1"); const right = await w.product("RIGHT-1");
      const wrong = (await w.client.query("select id from variants where organization_id = $1 and sku = 'WRONG-1'", [w.orgId])).rows[0].id as string;
      const payload = order([item("OLD-CODE", { quantity: 2 }), item("WRONG-1")]);
      const id = await enter(payload);
      await link.matchProduct(w.orgId, { sku: "OLD-CODE", variantId: wrong, orderId: id }, person);
      expect((await link.view(w.orgId, id))!.items).toMatchObject([{ sku: "OLD-CODE", matchedTo: "WRONG-1" }]);
      expect(await link.matchProduct(w.orgId, { sku: "OLD-CODE", variantId: right, orderId: id }, person)).toMatchObject({ orders: [{ id }] });
      // The one that was really ordered as WRONG-1 stays.
      expect(await lines(id)).toEqual(["2 RIGHT-1", "1 WRONG-1"]);
      expect((await shopify.refreshImported(w.orgId, id, payload)).lines).toBe("same");
      // The same when the two look alike in number and price.
      const alike = await enter(order([item("OLD-TWIN"), item("WRONG-1")]));
      await link.matchProduct(w.orgId, { sku: "OLD-TWIN", variantId: wrong, orderId: alike }, person);
      await link.matchProduct(w.orgId, { sku: "OLD-TWIN", variantId: right, orderId: alike }, person);
      expect(await lines(alike)).toEqual(["1 RIGHT-1", "1 WRONG-1"]);
      // A product taken off sale is not given to new orders.
      await w.client.query("update products set status = 'archived' where id = (select product_id from variants where id = $1)", [right]);
      expect(await lines(await enter(order([item("OLD-CODE")])))).toEqual(["1 OLD-CODE"]);
    });

    it("a match made while the order is read again is not undone, and nobody waits for the other forever", async () => {
      const real = await w.product("RACE-REAL");
      for (let round = 0; round < 6; round += 1) {
        const gone = `RACE-GONE-${round}`;
        const payload = order([item(gone)]);
        const id = await enter(payload);
        const done = await Promise.allSettled([
          shopify.refreshImported(w.orgId, id, { ...payload, line_items: [item(gone, { quantity: 2 })] as never }),
          link.matchProduct(w.orgId, { sku: gone, variantId: real, orderId: id }, person),
        ]);
        expect(done.map((d) => d.status)).toEqual(["fulfilled", "fulfilled"]);
        expect(await lines(id)).toEqual(["2 RACE-REAL"]);
      }
    });
  });

  describe("changed in the store after the team took it on", () => {
    it("says nothing when the same address is written another way, or an item is split over two lines", async () => {
      await w.product("SAME-A");
      const payload = order([item("SAME-A", { quantity: 3 })]);
      const id = await enter(payload);
      await w.client.query("update orders set status = 'label_created' where id = $1", [id]);
      const again = { ...payload, line_items: [item("SAME-A", { quantity: 2 }), item("SAME-A")] as never, shipping_address: { ...payload.shipping_address, province: "القاهرة" } };
      expect(await shopify.refreshImported(w.orgId, id, again)).toEqual({ address: false, lines: "same" });
      expect(await problems(id)).toEqual([]);
    });

    it("opens one problem for other items, and closes it when both agree again", async () => {
      await w.product("SYNC-A"); await w.product("SYNC-B");
      const payload = order([item("SYNC-A")]);
      const id = await enter(payload);
      await w.validation.validate(w.orgId, id, w.locationId, null);
      await w.lifecycle.transition(w.orgId, id, "confirmed", null);
      const other = { ...payload, line_items: [item("SYNC-B")] as never };
      expect((await shopify.refreshImported(w.orgId, id, other)).lines).toBe("noted");
      await shopify.refreshImported(w.orgId, id, other);
      expect(await lines(id)).toEqual(["1 SYNC-A"]);
      expect(await problems(id)).toEqual(["SHOPIFY_ITEMS_DIFFER"]);
      await shopify.refreshImported(w.orgId, id, payload);
      expect(await problems(id)).toEqual([]);
    });

    it("frees the stock of an order on hold when its items are changed there", async () => {
      await w.product("HELD-A"); await w.product("HELD-B");
      const payload = order([item("HELD-A")]);
      const id = await enter(payload);
      await w.validation.validate(w.orgId, id, w.locationId, null);
      await w.lifecycle.transition(w.orgId, id, "on_hold", null);
      expect((await shopify.refreshImported(w.orgId, id, { ...payload, line_items: [item("HELD-B")] as never })).lines).toBe("replaced");
      expect(await w.stock("HELD-A")).toEqual([20, 0]);
    });

    it("tells a person about another phone, once, and about another address when the label exists", async () => {
      await w.product("SYNC-C");
      const payload = order([item("SYNC-C")]);
      const id = await enter(payload);
      const phone = { ...payload, phone: "01299999999" };
      await shopify.refreshImported(w.orgId, id, phone);
      await shopify.refreshImported(w.orgId, id, phone);
      expect(await problems(id)).toEqual(["SHOPIFY_PHONE_CHANGED"]);
      const moved = (address1: string) => ({ ...phone, shipping_address: { ...payload.shipping_address, address1 } });
      await shopify.refreshImported(w.orgId, id, moved("2 Nile St"));
      expect(await problems(id)).toEqual(["SHOPIFY_PHONE_CHANGED"]);
      await w.client.query("update orders set status = 'label_created' where id = $1", [id]);
      await shopify.refreshImported(w.orgId, id, moved("3 Nile St"));
      expect(await problems(id)).toEqual(["SHOPIFY_ADDRESS_CHANGED", "SHOPIFY_PHONE_CHANGED"]);
    });
  });

  describe("a person's edit that meets another one in the store", () => {
    /** The store's order, and what SATURN sent to it. */
    const store = { address: { address1: "1 Nile St", address2: null, city: "Cairo", province: "Cairo" } as Record<string, string | null>, lines: [] as Array<{ id: string; sku: string | null; title: string; quantity: number; variant: { id: string } | null }>, sent: [] as string[] };
    const fake = (async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      const name = /(?:query|mutation) (\w+)/.exec(query)![1]!;
      const ok = { userErrors: [] };
      const reply = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
      if (name === "saturnOrderShipping") return reply({ order: { shippingAddress: store.address } });
      if (name === "saturnOrderEditBegin") return reply({ orderEditBegin: { calculatedOrder: { id: "calc", lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: store.lines } }, ...ok } });
      store.sent.push(name === "saturnOrderEditSetQuantity" ? `${name} ${String(variables.lineItemId)}=${String(variables.quantity)}` : name);
      return reply({ orderUpdate: ok, orderEditSetQuantity: ok, orderEditAddVariant: ok, orderEditCommit: ok });
    }) as unknown as typeof fetch;
    const tokens = { getAccessToken: async () => "t" };
    const send = () => new ShopifyPendingWrites(w.pool, tokens, { orderEdits: new ShopifyOrderEdits(w.pool, tokens as never, fake) }, fake).run(w.orgId, "invented.myshopify.com");
    const edits = () => new OrderEditService(w.pool);

    it("is not sent over the other address until a person says so", async () => {
      await w.product("ADR-1");
      const id = await enter(order([item("ADR-1")]));
      await runWithUser(person, () => edits().editAddress(w.orgId, id, { line1: "9 Team St", city: "Cairo", governorate: "Cairo" }));
      store.address = { ...store.address, address1: "5 Store St" };
      store.sent = [];
      expect(await send()).toMatchObject({ sent: 0, failed: 1 });
      expect(store.sent).toEqual([]);
      const [edit] = (await link.view(w.orgId, id))!.edits;
      expect(edit).toMatchObject({ what: "order_address", status: "failed", changedInStore: true });
      // Not tried again by itself.
      expect(await send()).toMatchObject({ sent: 0, failed: 0 });
      expect(await link.decide(w.orgId, id, edit!.id, "send")).toBe(true);
      expect(await send()).toMatchObject({ sent: 1, failed: 0 });
      expect(store.sent).toEqual(["saturnOrderAddress"]);
      expect((await link.view(w.orgId, id))!.edits).toEqual([]);
    });

    it("goes out as before when nobody touched the store's address", async () => {
      const id = await enter(order([item("ADR-1")]));
      store.address = { ...store.address, address1: "1 nile st " };
      await runWithUser(person, () => edits().editAddress(w.orgId, id, { line1: "9 Team St", city: "Cairo", governorate: "Cairo" }));
      expect(await send()).toMatchObject({ sent: 1, failed: 0 });
    });

    it("is not sent over other items; kept as the store has them when a person says so", async () => {
      await linked(await w.product("LIN-1"), "601"); await linked(await w.product("LIN-2"), "602");
      const id = await enter(order([item("LIN-1", { variant_id: 601, quantity: 2 })]));
      await runWithUser(person, () => edits().editLines(w.orgId, id, { lines: [{ sku: "LIN-1", quantity: 1 }] }));
      const line = (n: string, sku: string | null, quantity: number) => ({ id: `line-${n}`, sku, title: "x", quantity, variant: { id: `gid://shopify/ProductVariant/${n}` } });
      store.lines = [line("601", "LIN-1", 2), line("602", "LIN-2", 1)];
      store.sent = [];
      expect(await send()).toMatchObject({ sent: 0, failed: 1 });
      expect(store.sent).toEqual([]);
      const [edit] = (await link.view(w.orgId, id))!.edits;
      expect(await link.decide(w.orgId, id, edit!.id, "drop")).toBe(true);
      expect(await link.decide(w.orgId, id, edit!.id, "send")).toBe(false);
      expect(await send()).toMatchObject({ sent: 0, failed: 0 });

      // Nobody else touched it, and the store writes another SKU for the same product: only the number changes.
      const same = await enter(order([item("LIN-1", { variant_id: 601, quantity: 2 })]));
      await runWithUser(person, () => edits().editLines(w.orgId, same, { lines: [{ sku: "LIN-1", quantity: 1 }] }));
      store.lines = [line("601", null, 2)];
      expect(await send()).toMatchObject({ sent: 1, failed: 0 });
      expect(store.sent).toEqual(["saturnOrderEditSetQuantity line-601=1", "saturnOrderEditCommit"]);
    });
  });

  describe("SATURN's own edits are never taken for somebody else's", () => {
    beforeAll(async () => { await w.product("OWN-ADR"); });

    it("the database and the program read an address in the same words", async () => {
      for (const [line1, line2, city, governorate] of [["  12 شارع النيل\u00a0 الدور  3\n", null, "مدينة نصر", "القاهرة"], ["1\tNile ST", " ", "Giza", "GIZA"], ["No address in Shopify", null, null, "Nowhereland"]] as const) {
        const code = resolveGovernorate(governorate);
        const { rows } = await w.client.query("select app_address_hash($1, $2, $3, coalesce($4, $5)) as hash", [line1, line2, city, code, governorate]);
        expect(rows[0].hash).toBe(addressHash({ line1, line2, city, governorate }));
      }
    });

    it.each(["a newer save while it was sent", "an answer that got lost"])("address: %s", async (what) => {
      const id = await enter(order([item("OWN-ADR")]));
      const edit = (line1: string) => runWithUser(person, () => new OrderEditService(w.pool).editAddress(w.orgId, id, { line1, city: "Cairo", governorate: "القاهرة" }));
      const s = imitation({ address1: "1 Nile St", address2: null, city: "Cairo", province: "Cairo" });
      await edit("2 Team St");
      s.onSend = async () => {
        s.onSend = null;
        if (what.startsWith("a newer")) await edit("3 Team St");
        else throw new Error("connection lost");
      };
      await s.send();
      if (!what.startsWith("a newer")) await edit("3 Team St");
      expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
      expect(s.address.address1).toBe("3 Team St");
      expect((await link.view(w.orgId, id))!.edits).toEqual([]);
    });

    it("\"send ours\" counts for the version the person saw, not for a later one", async () => {
      const id = await enter(order([item("OWN-ADR")]));
      const s = imitation({ address1: "5 Store St", address2: null, city: "Cairo", province: "Cairo" });
      await runWithUser(person, () => new OrderEditService(w.pool).editAddress(w.orgId, id, { line1: "9 Team St", city: "Cairo", governorate: "Cairo" }));
      await s.send();
      await link.decide(w.orgId, id, (await link.view(w.orgId, id))!.edits[0]!.id, "send");
      s.address = { ...s.address, address1: "6 Store St" };
      expect(await s.send()).toMatchObject({ sent: 0, failed: 1 });
      expect(s.address.address1).toBe("6 Store St");
      await link.decide(w.orgId, id, (await link.view(w.orgId, id))!.edits[0]!.id, "send");
      expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
    });

    it("an order without an address in the store, or with an empty province, is no conflict", async () => {
      for (const address of [{ address1: "1 Nile St", address2: " ", city: "Giza", province: "" }, { address1: null, address2: null, city: null, province: null }]) {
        const id = await enter(order([item("OWN-ADR")], { shipping_address: address }));
        const s = imitation(address);
        await runWithUser(person, () => new OrderEditService(w.pool).editAddress(w.orgId, id, { line1: "9 Team St", city: "Cairo", governorate: "Cairo" }));
        expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
      }
    });

    it("a send that arrived, then a newer save whose send did not", async () => {
      const id = await enter(order([item("OWN-ADR")]));
      const edit = (line1: string) => runWithUser(person, () => new OrderEditService(w.pool).editAddress(w.orgId, id, { line1, city: "Cairo", governorate: "Cairo" }));
      const s = imitation({ address1: "1 Nile St", address2: null, city: "Cairo", province: "Cairo" });
      await edit("2 Team St");
      s.onSend = async () => { s.onSend = null; await edit("3 Team St"); };
      await s.send();
      const arrived = s.address;
      s.onSend = async () => { s.onSend = null; s.address = arrived; throw new Error("connection refused"); };
      await s.send();
      await w.client.query("update shopify_pending_writes set next_attempt_at = null where entity_id = $1", [id]);
      expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
      expect(s.address.address1).toBe("3 Team St");
    });

    it("trying again from the health page settles a conflict like \"send ours\" does", async () => {
      const id = await enter(order([item("OWN-ADR")]));
      const s = imitation({ address1: "5 Store St", address2: null, city: "Cairo", province: "Cairo" });
      await runWithUser(person, () => new OrderEditService(w.pool).editAddress(w.orgId, id, { line1: "9 Team St", city: "Cairo", governorate: "Cairo" }));
      await s.send();
      await new ShopifyPendingWrites(w.pool, { getAccessToken: async () => "t" }, {}).retry(w.orgId, (await link.view(w.orgId, id))!.edits[0]!.id);
      expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
    });

    it("items: never guesses which of two sizes under one code to take away", async () => {
      const two = [item(null, { title: "Twin", variant_id: 831, variant_title: "M" }), item(null, { title: "Twin", variant_id: 832, variant_title: "L" })];
      const id = await enter(order(two));
      const sku = (await link.view(w.orgId, id))!.items[0]!.sku;
      await runWithUser(person, () => new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku, quantity: 1 }] }));
      const s = imitation({});
      s.lines = [["831", "M"], ["832", "L"]].map(([v, t]) => ({ id: `l${v}`, sku: null, title: "Twin", variantTitle: t, quantity: 1, variant: { id: `gid://shopify/ProductVariant/${v}` } }));
      expect(await s.send()).toMatchObject({ sent: 0, failed: 1 });
      expect(s.lines.map((l) => l.quantity)).toEqual([1, 1]);
      expect((await link.view(w.orgId, id))!.edits[0]!.error).toContain("several sizes");
    });

    it("items: an unknown one that got its product while the edit waited", async () => {
      const real = await w.product("LATE-REAL"); await linked(real, "701"); await linked(await w.product("LATE-KEEP"), "702");
      const id = await enter(order([item("LATE-GONE", { title: "Gone" }), item("LATE-KEEP", { variant_id: 702, quantity: 2 })]));
      await runWithUser(person, () => new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku: "LATE-GONE", quantity: 1 }, { sku: "LATE-KEEP", quantity: 1 }] }));
      await link.matchProduct(w.orgId, { sku: "LATE-GONE", variantId: real, orderId: id }, person);
      const s = imitation({});
      s.lines = [{ id: "l1", sku: "LATE-GONE", title: "Gone", quantity: 1, variant: null }, { id: "l2", sku: "LATE-KEEP", title: "Keep", quantity: 2, variant: { id: "gid://shopify/ProductVariant/702" } }];
      expect(await s.send()).toMatchObject({ sent: 1, failed: 0 });
      expect(s.lines.map((l) => l.quantity)).toEqual([1, 1]);
    });

    it("kept as the store has it after the order was taken on: a person is told what differs", async () => {
      await w.product("DROP-A"); await w.product("DROP-B");
      const payload = order([item("DROP-A", { quantity: 2 })]);
      const id = await enter(payload);
      await runWithUser(person, () => new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku: "DROP-A", quantity: 1 }] }));
      const theirs = { ...payload, line_items: [item("DROP-A", { quantity: 2 }), item("DROP-B")] as never };
      await w.client.query("update orders set status = 'confirmed' where id = $1", [id]);
      await shopify.refreshImported(w.orgId, id, theirs);
      expect(await problems(id)).toEqual([]);
      await link.decide(w.orgId, id, (await link.view(w.orgId, id))!.edits[0]!.id, "drop");
      expect((await shopify.refreshImported(w.orgId, id, theirs)).lines).toBe("noted");
      expect(await problems(id)).toEqual(["SHOPIFY_ITEMS_DIFFER"]);
      expect((await shopify.refreshImported(w.orgId, id, theirs)).lines).toBe("same");
    });
  });

  /** A store of our own that remembers one order. */
  function imitation(address: Record<string, string | null>) {
    const tokens = { getAccessToken: async () => "t" };
    const s = {
      address, lines: [] as Array<{ id: string; sku: string | null; title: string; quantity: number; variant: { id: string } | null }>,
      onSend: null as (() => Promise<void>) | null,
      send: () => new ShopifyPendingWrites(w.pool, tokens, { orderEdits: new ShopifyOrderEdits(w.pool, tokens as never, call) }, call).run(w.orgId, "invented.myshopify.com"),
    };
    const call = (async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
      const ok = { userErrors: [] };
      const reply = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
      if (query.includes("saturnOrderShipping")) return reply({ order: { shippingAddress: s.address } });
      if (query.includes("saturnOrderEditBegin")) return reply({ orderEditBegin: { calculatedOrder: { id: "calc", lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: s.lines } }, ...ok } });
      if (query.includes("saturnOrderAddress")) s.address = variables.input.shippingAddress;
      if (query.includes("saturnOrderEditSetQuantity")) s.lines = s.lines.map((l) => (l.id === variables.lineItemId ? { ...l, quantity: variables.quantity } : l));
      await s.onSend?.();
      return reply({ orderUpdate: ok, orderEditSetQuantity: ok, orderEditAddVariant: ok, orderEditCommit: ok });
    }) as unknown as typeof fetch;
    return s;
  }

  it("tries a held order with the copy the store has now, or the kept one when the store does not answer", async () => {
    await w.product("HOLD-X");
    const broken = order([item("HOLD-X")], { phone: null });
    const held = await shopify.importPayload(w.orgId, broken);
    expect(held).toMatchObject({ status: "failed", errorCode: "shopify-missing-phone" });
    shopify.useOrderReader(async () => { throw new Error("Shopify did not answer."); });
    expect(await shopify.retryImport(w.orgId, held.id, true)).toMatchObject({ status: "failed", errorCode: "shopify-missing-phone" });
    shopify.useOrderReader(async () => ({ ...broken, phone: "01088888888" }));
    expect(await shopify.retryImport(w.orgId, held.id)).toMatchObject({ status: "failed" });
    expect(await shopify.retryImport(w.orgId, held.id, true)).toMatchObject({ status: "imported" });
  });

  it("compares a late order with the orders of its own days, not with today's", async () => {
    const { DuplicateDetectionService } = await import("../src/contexts/sales/orders/duplicate-detection-service");
    const check = new DuplicateDetectionService(w.store, w.validationDeps.exceptions, { now: () => new Date() });
    await w.product("DUP-X");
    const phone = "01055555555";
    await w.order("DUP-X", { customer: { phone } });
    const late = await w.order("DUP-X", { customer: { phone } });
    await w.client.query("update orders set created_at = now() - interval '90 days' where id = $1", [late]);
    expect(await check.checkAndFlag(w.orgId, (await w.store.getById(w.orgId, late))!)).toBeNull();
    const old = await w.order("DUP-X", { customer: { phone } });
    await w.client.query("update orders set created_at = now() - interval '90 days 2 hours' where id = $1", [old]);
    expect(await check.checkAndFlag(w.orgId, (await w.store.getById(w.orgId, late))!)).toMatchObject({ duplicateOfOrderId: old });
  });

  it("holds stock once also for a person who sees no warehouse", async () => {
    await w.product("BLIND-1");
    const id = await w.order("BLIND-1");
    await w.validation.validate(w.orgId, id, w.locationId, null);
    const agent = await addTestMember(w.client, w.orgId, "support");
    await runWithUser(agent, async () => {
      await w.lifecycle.transition(w.orgId, id, "on_hold", { type: "user", id: agent });
      expect((await w.validation.validate(w.orgId, id, w.locationId, { type: "user", id: agent })).status).toBe("validated");
    });
    expect(await w.stock("BLIND-1")).toEqual([20, 2]);
  });
});
