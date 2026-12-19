import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyCustomerSync, fingerprint } from "../src/contexts/integration/integrations/shopify/customer-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * The customers step against Postgres: a customer whose Shopify details
 * cannot be applied is not rewritten on every sync, and two Shopify
 * customers sharing a phone no longer take the link from each other.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const T = "00000000-0000-4000-8000-00000000e701";
const SHOP = "customers-test.myshopify.com"; // not a writable store: nothing is sent

interface Remote { id: string; firstName: string | null; lastName: string | null; email: string | null; phone: string | null }

describe.skipIf(!runDbTests)("Shopify customers step (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  let remote: Remote[] = [];
  const fetchImpl = (async () =>
    new Response(
      JSON.stringify({
        data: {
          customers: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: remote.map((r) => ({ ...r, defaultAddress: null })),
          },
        },
      }),
      { status: 200 },
    )) as unknown as typeof fetch;
  const sync = new ShopifyCustomerSync(pool, tokens, fetchImpl);

  async function customer(phone: string, name: string, email: string | null, link?: string) {
    const id = randomUUID();
    await client.query(`insert into customers (id, organization_id, phone, full_name, email) values ($1, $2, $3, $4, $5)`, [id, T, phone, name, email]);
    if (link) {
      await client.query(
        `insert into shopify_customer_links (organization_id, customer_id, shopify_customer_id, synced_hash, synced_at) values ($1, $2, $3, $4, now())`,
        [T, id, link, fingerprint({ fullName: name, email, phone })],
      );
    }
    return id;
  }
  const row = async (id: string) =>
    (await client.query<{ full_name: string; email: string | null; updated_at: Date; link: string | null }>(
      `select c.full_name, c.email, c.updated_at, l.shopify_customer_id as link
         from customers c left join shopify_customer_links l on l.customer_id = c.id where c.id = $1`,
      [id],
    )).rows[0]!;

  async function cleanup() {
    for (const table of ["shopify_customer_links", "customers"]) {
      await client.query(`delete from ${table} where organization_id = $1`, [T]);
    }
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [T]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'customers-sync', 'Customers Sync')", [T]);
  });
  beforeEach(async () => {
    await cleanup();
    remote = [];
  });
  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [T]);
    await client.end();
    await pool.end();
  });

  it("does not rewrite a customer whose Shopify email belongs to another customer, sync after sync", async () => {
    const mine = await customer("+201000000101", "Mona", "mona@example.com", "gid://shopify/Customer/1");
    await customer("+201000000102", "Other", "taken@example.com");
    remote = [
      { id: "gid://shopify/Customer/1", firstName: "Mona", lastName: null, email: "taken@example.com", phone: "+201000000101" },
      { id: "gid://shopify/Customer/2", firstName: "Other", lastName: null, email: "taken@example.com", phone: "+201000000102" },
    ];
    const before = (await row(mine)).updated_at;
    for (let i = 0; i < 2; i += 1) {
      const r = await sync.run(T, SHOP);
      expect(r.failed).toBe(0);
      // Customer 2 is linked on the first run; Mona is never "updated".
      expect(r.updatedFromShopify).toBe(0);
    }
    const after = await row(mine);
    expect(after.email).toBe("mona@example.com");
    expect(after.updated_at.getTime()).toBe(before.getTime());
  });

  it("a real change from Shopify is applied once, then the customer is in step", async () => {
    const mine = await customer("+201000000201", "Sara", null, "gid://shopify/Customer/3");
    remote = [{ id: "gid://shopify/Customer/3", firstName: "Sara", lastName: "Ali", email: null, phone: "+201000000201" }];
    expect((await sync.run(T, SHOP)).updatedFromShopify).toBe(1);
    expect((await row(mine)).full_name).toBe("Sara Ali");
    const second = await sync.run(T, SHOP);
    expect(second.updatedFromShopify).toBe(0);
    expect(second.inStep).toBe(1);
  });

  it("two Shopify customers with one phone: the link stays where it is", async () => {
    const mine = await customer("+201000000301", "Omar", null, "gid://shopify/Customer/4");
    remote = [
      { id: "gid://shopify/Customer/4", firstName: "Omar", lastName: null, email: null, phone: "+201000000301" },
      { id: "gid://shopify/Customer/5", firstName: "Omar B", lastName: null, email: null, phone: "+201000000301" },
    ];
    for (let i = 0; i < 2; i += 1) {
      const r = await sync.run(T, SHOP);
      expect(r.shared).toBe(1);
      expect(r.linked).toBe(0);
      expect((await row(mine)).link).toBe("gid://shopify/Customer/4");
      expect((await row(mine)).full_name).toBe("Omar");
    }
    // Order does not matter: the same when the other one comes first.
    remote.reverse();
    expect((await sync.run(T, SHOP)).shared).toBe(1);
    expect((await row(mine)).link).toBe("gid://shopify/Customer/4");
  });

  it("the link moves when the Shopify customer it pointed to is gone", async () => {
    const mine = await customer("+201000000401", "Huda", null, "gid://shopify/Customer/6");
    remote = [{ id: "gid://shopify/Customer/7", firstName: "Huda", lastName: null, email: null, phone: "+201000000401" }];
    const r = await sync.run(T, SHOP);
    expect(r.linked).toBe(1);
    expect((await row(mine)).link).toBe("gid://shopify/Customer/7");
  });
});
