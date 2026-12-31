import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyStockSync } from "../src/contexts/integration/integrations/shopify/stock-sync";
import type { InventoryService } from "../src/contexts/inventory/inventory/service";
import { AdjustmentService } from "../src/contexts/inventory/stock/adjustment-service";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a5701";
const SHOP = "stock-mirror.myshopify.com";
const ITEM = (n: number) => `gid://shopify/InventoryItem/${n}`;

interface Vars { cursor?: string | null; key: string; id: string; ids: string[]; inventoryItemId: string; input: { quantities: Array<{ inventoryItemId: string; quantity: number; changeFromQuantity: number }>; changes: Array<{ inventoryItemId: string; delta: number }> } }

/** The stock step against an invented Shopify that keeps its own numbers. */
describe.skipIf(!runDbTests)("stock step (DB)", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const location = randomUUID();
  const variants = [randomUUID(), randomUUID()];
  /** Shopify's side: on-hand per item; null: the location does not stock it. */
  let store: Map<string, number | null>;
  let keys: Set<string>;
  /** What happens to the next quantity writes. */
  let next: Array<"applied, answer lost" | "nothing, no answer">;
  let writes = 0;
  /** The list ends in an error after the first item. */
  let breaks = false;
  let twice = false;
  /** On Shopify's side but not carried by the location: hidden from its lists. */
  let hidden: Map<string, number>;

  const shopify = (async (_url: unknown, init?: RequestInit) => {
    const { query, variables: v } = JSON.parse(String(init?.body)) as { query: string; variables: Vars };
    const data = (d: unknown) => new Response(JSON.stringify({ data: d }));
    const level = (n: number) => ({ quantities: [{ name: "available", quantity: n }, { name: "on_hand", quantity: n }] });
    if (query.includes("inventorySetQuantities")) {
      writes += 1;
      const how = next.shift();
      if (how === "nothing, no answer") throw new Error("timed out");
      if (!keys.has(v.key)) {
        const stale = v.input.quantities.some((q) => store.get(q.inventoryItemId) !== q.changeFromQuantity);
        if (stale) return data({ inventorySetQuantities: { userErrors: [{ message: "stale", code: "CHANGE_FROM_QUANTITY_STALE" }] } });
        for (const q of v.input.quantities) store.set(q.inventoryItemId, q.quantity);
        keys.add(v.key);
      }
      if (how === "applied, answer lost") throw new Error("timed out");
      return data({ inventorySetQuantities: { userErrors: [] } });
    }
    if (query.includes("saturnStockedHere")) {
      return data({ inventoryItem: { inventoryLevel: hidden.has(v.inventoryItemId) ? { isActive: false } : store.get(v.inventoryItemId) === null ? null : { isActive: true } } });
    }
    if (query.includes("inventoryActivate")) {
      store.set(v.inventoryItemId, hidden.get(v.inventoryItemId) ?? 0);
      hidden.delete(v.inventoryItemId);
      return data({ inventoryActivate: { userErrors: [] } });
    }
    if (query.includes("inventoryAdjustQuantities")) {
      const how = next.shift();
      const { inventoryItemId: id, delta } = v.input.changes[0]!;
      // As documented from 2026-04 on: taken without an error, but not for sale.
      if (store.get(id) === null) hidden.set(id, (hidden.get(id) ?? 0) + delta);
      else store.set(id, store.get(id)! + delta);
      if (how) throw new Error("timed out");
      return data({ inventoryAdjustQuantities: { userErrors: [] } });
    }
    if (query.includes("stockNow")) return data({ inventoryItem: { inventoryLevel: level(store.get(v.id) ?? 0) } });
    if (query.includes("stockLeftOut")) return data({ nodes: v.ids.map((id: string) => ({ id, tracked: true, inventoryLevel: hidden.has(id) ? { isActive: false, ...level(hidden.get(id)!) } : store.get(id) === null ? null : { isActive: true, ...level(store.get(id) ?? 0) } })) });
    if (query.includes("inventoryLevels")) {
      if (breaks && v.cursor) return new Response("", { status: 502 });
      if (breaks) return data({ location: { inventoryLevels: { pageInfo: { hasNextPage: true, endCursor: "1" }, nodes: [{ item: { id: ITEM(0) }, ...level(store.get(ITEM(0))!) }] } } });
      return data({ location: { inventoryLevels: { pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [...store, ...(twice ? [[ITEM(0), store.get(ITEM(0))!] as const] : [])].filter(([, n]) => n !== null).map(([id, n]) => ({ item: { id }, ...level(n!) })) } } });
    }
    return data({ locations: { nodes: [{ id: "gid://shopify/Location/5", name: "Shop", isActive: true }] } });
  }) as unknown as typeof fetch;

  /** Runs once, right after the stock step has read SATURN's numbers. */
  let meanwhile: (() => Promise<unknown>) | null = null;
  const watched = new Proxy(pool, { get: (target, key) => key !== "connect" ? Reflect.get(target, key) : async () => {
    const c = await target.connect();
    return new Proxy(c, { get: (conn, k) => k !== "query" ? (typeof Reflect.get(conn, k) === "function" ? (Reflect.get(conn, k) as () => unknown).bind(conn) : Reflect.get(conn, k))
      : async (sql: string, args?: unknown[]) => {
        const r = await conn.query(sql, args);
        if (meanwhile && String(sql).includes("select s.last_quantity")) { const work = meanwhile; meanwhile = null; await work(); }
        return r;
      } });
  } });

  const step = async () => {
    const sync = new ShopifyStockSync(watched, { getAccessToken: async () => "t" } as unknown as AdminTokenManager,
      { listLocations: async () => [{ id: location, code: "SHOPIFY-5" }] } as unknown as InventoryService,
      new AdjustmentService(new StockService({ store: new PgStockStore(pool), clock: systemClock })), shopify);
    return runAsServer(() => sync.run(ORG, null));
  };
  const here = async (n = 0) => (await client.query<{ quantity: number }>("select quantity from stock_balances where variant_id = $1 and location_id = $2 and bucket = 'on_hand'", [variants[n], location])).rows[0]?.quantity;
  const setHere = (n: number, quantity: number) => client.query(
    `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, 'on_hand', $4)
     on conflict (variant_id, location_id, bucket) do update set quantity = excluded.quantity`, [ORG, variants[n], location, quantity]);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'stock-mirror', 'S')", [ORG]);
    await client.query("insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret) values ($1, $2, '', true, 'dev_dashboard', 'i', 's')", [ORG, SHOP]);
    const product = randomUUID();
    await client.query("insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'p', 'p')", [product, ORG]);
    for (const [i, v] of variants.entries()) {
      await client.query("insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)", [v, ORG, product, `MIRROR-${i}`]);
      await client.query("insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at) values ($1, $2, $3, $4, now())", [ORG, v, `gid://shopify/ProductVariant/${i}`, ITEM(i)]);
    }
    await client.query("insert into locations (id, organization_id, type, name, code) values ($1, $2, 'warehouse', 'Shop', 'SHOPIFY-5')", [location, ORG]);
  });
  beforeEach(async () => {
    store = new Map([[ITEM(0), 10], [ITEM(1), 12]]);
    hidden = new Map();
    keys = new Set();
    next = [];
    writes = 0;
    await client.query("delete from shopify_pending_writes where organization_id = $1", [ORG]);
    vi.stubEnv("SHOPIFY_WRITE_SHOPS", "");
    expect((await step()).status).toBe("success");
    expect([await here(0), await here(1)]).toEqual([10, 12]);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it("does not undo a person's count that is still on its way to Shopify", async () => {
    await setHere(0, 7);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id, detail) values ($1, 'stock', $2, $3)", [ORG, variants[0], JSON.stringify({ delta: -3, location_id: location })]);
    await step();
    expect(await here(0)).toBe(7);
    // Sent: Shopify has it, and both agree.
    store.set(ITEM(0), 7);
    await client.query("update shopify_pending_writes set done_at = now(), status = 'succeeded' where organization_id = $1", [ORG]);
    await step();
    expect(await here(0)).toBe(7);
  });

  it("an item taken off the location in Shopify has nothing left there", async () => {
    store.set(ITEM(1), null);
    expect(await step()).toMatchObject({ status: "success", adjusted: 1, failed: 0 });
    expect([await here(0), await here(1)]).toEqual([10, 0]);
    expect(await step()).toMatchObject({ adjusted: 0 });
    store.set(ITEM(1), 4); // stocked there again
    await step();
    expect(await here(1)).toBe(4);
  });

  const sendEdits = () => runAsServer(() => new ShopifyPendingWrites(pool, { getAccessToken: async () => "t" }, {}, shopify).run(ORG, SHOP));
  const personAdds = async (delta: number, detail: object = {}, status = "pending") => {
    await setHere(0, (await here(0))! + delta);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id, detail, status) values ($1, 'stock', $2, $3, $4)",
      [ORG, variants[0], JSON.stringify({ delta, location_id: location, ...detail }), status]);
  };
  const openEdits = async () => (await client.query("select 1 from shopify_pending_writes where organization_id = $1 and done_at is null", [ORG])).rowCount;

  it("goods received where Shopify no longer carried the item: for sale there again, and not wiped here", async () => {
    store.set(ITEM(0), null);
    await step();
    expect(await here(0)).toBe(0);
    await personAdds(5);
    expect(await sendEdits()).toMatchObject({ sent: 1 });
    await step();
    expect([store.get(ITEM(0)), await here(0)]).toEqual([5, 5]);
  });

  it("a number Shopify holds at a location without the item is not wiped here", async () => {
    store.set(ITEM(0), null);
    hidden.set(ITEM(0), 10);
    await step();
    expect(await here(0)).toBe(10);
  });

  it("an item merely missing from the list keeps its stock", async () => {
    const real = store;
    store = new Map([[ITEM(0), 10]]);
    store.get = ((id: string) => real.get(id)) as never;
    await step();
    expect(await here(1)).toBe(12);
  });

  describe("a store SATURN may write to", () => {
    beforeEach(() => vi.stubEnv("SHOPIFY_WRITE_SHOPS", SHOP));

    it("leaves pieces alone that were told as shipped while the answer is missing, and not longer", async () => {
      const customer = randomUUID(), order = randomUUID();
      await client.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201012345671', 'C')", [customer, ORG]);
      await client.query("insert into orders (id, organization_id, order_number, customer_id, status) values ($1, $2, 'SM-1', $3, 'shipped')", [order, ORG, customer]);
      // Two shipped: SATURN counted them, Shopify too, but SATURN does not know that yet.
      await setHere(0, 8);
      store.set(ITEM(0), 8);
      await client.query("insert into shopify_shipping_attempts (organization_id, order_id, location_gid, fulfillment_order_ids, units) values ($1, $2, 'gid://shopify/Location/5', '{x}', $3)", [ORG, order, JSON.stringify({ "gid://shopify/ProductVariant/0": 2 })]);
      store.set(ITEM(1), 11); // Another item sold there goes on as always.
      await step();
      expect([await here(0), await here(1), writes]).toEqual([8, 11, 0]);
      // Settled: the agreed number was lowered, and nothing moves.
      await client.query("delete from shopify_shipping_attempts where organization_id = $1", [ORG]);
      await client.query("update shopify_stock_state set last_quantity = 8 where organization_id = $1 and variant_id = $2", [ORG, variants[0]]);
      await step();
      expect([await here(0), store.get(ITEM(0))]).toEqual([8, 8]);
      await client.query("delete from orders where id = $1", [order]);
    });

    it.each<[string, typeof next]>([
      ["once", ["applied, answer lost"]],
      ["twice", ["applied, answer lost", "nothing, no answer"]],
    ])("Shopify took the change and its answer was lost %s: counted once", async (_n, how) => {
      await setHere(0, 12);
      next = [...how];
      expect(await step()).toMatchObject({ pushed: 1, conflicts: 0 });
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([12, 12]);
    });

    it("a list that breaks off halfway: what was sold there counts once", async () => {
      store.set(ITEM(0), 8);
      await setHere(1, 13);
      breaks = true;
      expect((await step()).status).toBe("failed");
      breaks = false;
      await step(); await step();
      expect([store.get(ITEM(0)), await here(0), store.get(ITEM(1)), await here(1)]).toEqual([8, 8, 13, 13]);
    });

    it("no answer and nothing changed there: sent again by the next sync, once", async () => {
      await setHere(0, 12);
      next = Array(4).fill("nothing, no answer");
      await step();
      expect(store.get(ITEM(0))).toBe(10);
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([12, 12]);
      expect(writes).toBeGreaterThan(4);
    });

    it("a person's change that arrived is one change, not two", async () => {
      await personAdds(5);
      expect(await sendEdits()).toMatchObject({ sent: 1 });
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([15, 15]);
    });

    it("an item listed twice is counted once", async () => {
      store.set(ITEM(0), 8);
      twice = true;
      try { expect((await step()).status).toBe("success"); } finally { twice = false; }
      expect([store.get(ITEM(0)), await here(0)]).toEqual([8, 8]);
    });

    it("the agreed number that can't be saved once: nothing is counted twice, edit or merge", async () => {
      await personAdds(5, { sent_at: new Date(0).toISOString() });
      store.set(ITEM(0), 13);
      await sendEdits();
      await setHere(0, 13);
      const fail = (n: number) => client.query(`
        create sequence test_state_n;
        create function test_no_state() returns trigger language plpgsql as $f$ begin if nextval('test_state_n') <= ${n} then raise exception 'no room'; end if; return new; end $f$;
        create trigger test_no_state before insert or update on shopify_stock_state for each row when (new.organization_id = '${ORG}') execute function test_no_state()`);
      const heal = () => client.query("drop trigger if exists test_no_state on shopify_stock_state; drop function if exists test_no_state(); drop sequence if exists test_state_n");
      try { await fail(100); expect((await step()).status).toBe("failed"); } finally { await heal(); }
      expect(await openEdits()).toBe(1); // still open, so not merged as a new change
      await step(); await step();
      expect([store.get(ITEM(0)), await here(0), await openEdits()]).toEqual([13, 13, 0]);
      store.set(ITEM(1), 8);
      try { await fail(1); await step(); } finally { await heal(); }
      await step();
      expect([store.get(ITEM(1)), await here(1)]).toEqual([8, 8]);
    });

    it("a change Shopify may already have waits for a person, and closes when both numbers agree", async () => {
      await personAdds(5, { sent_at: new Date(0).toISOString() });
      store.set(ITEM(0), 13); // 10, a sale of 2, and the 5 arrived
      expect(await sendEdits()).toMatchObject({ failed: 1 });
      await step();
      expect([store.get(ITEM(0)), await here(0), await openEdits()]).toEqual([13, 15, 1]);
      await setHere(0, 13); // the person compared, and wrote down the sale
      await step();
      expect([store.get(ITEM(0)), await here(0), await openEdits()]).toEqual([13, 13, 0]);
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([13, 13]);
    });

    it("an edit saved, or closed by a person, while the numbers are read is counted once", async () => {
      meanwhile = () => personAdds(5);
      await step();
      expect(await sendEdits()).toMatchObject({ sent: 1 });
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([15, 15]);

      await personAdds(5, { sent_at: new Date(0).toISOString() }, "failed");
      store.set(ITEM(0), 19); // it had arrived, and one was sold
      const { id } = (await client.query("select id from shopify_pending_writes where organization_id = $1 and done_at is null", [ORG])).rows[0];
      meanwhile = () => new ShopifyPendingWrites(pool, { getAccessToken: async () => "t" }, {}, shopify).markArrived(ORG, id);
      await step();
      expect(meanwhile).toBeNull();
      await step();
      expect([store.get(ITEM(0)), await here(0)]).toEqual([19, 19]);
    });

    it("a sale there at the same moment is refused and merged, not overwritten", async () => {
      await setHere(0, 12);
      const real = store.get.bind(store);
      let first = true;
      store.get = ((id: string) => { if (id === ITEM(0) && first && writes > 0) { first = false; store.set(ITEM(0), 9); } return real(id); }) as never;
      expect((await step()).conflicts).toBe(1);
      await step();
      expect([real(ITEM(0)), await here(0)]).toEqual([11, 11]);
    });
  });

  it("a refused token is replaced at the next call, a pasted one is kept", async () => {
    let given = 0;
    const tokens = new AdminTokenManager(pool, (async () => {
      given += 1;
      return new Response(JSON.stringify({ access_token: `t${given}`, scope: "read_orders", expires_in: 86_399 }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch);
    const get = () => runAsServer(() => tokens.getAccessToken(ORG));
    expect([await get(), await get()]).toEqual(["t1", "t1"]);
    await tokens.forgetRefused(SHOP, "another token");
    expect(await get()).toBe("t1");
    await tokens.forgetRefused(SHOP, "t1");
    expect([await get(), await get()]).toEqual(["t2", "t2"]);
  });
});
