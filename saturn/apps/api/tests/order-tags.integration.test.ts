import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { cleanViewQuery, OrderTagService } from "../src/contexts/sales/orders/tag-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** G11: tags group orders without touching them; views are private unless shared. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a1101";
const OTHER = "00000000-0000-4000-8000-0000000a1102";

describe("what a view keeps", () => {
  it("known filters only, never the search text", () => {
    expect(cleanViewQuery("q=01012345678&gov=EG-C&evil=1&range=all&min=")).toBe("range=all&gov=EG-C");
    expect(cleanViewQuery("q=Mona")).toBe("");
  });
});

describe.skipIf(!runDbTests)("order tags and views", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const service = new OrderTagService(pool);
  const orders = new PgOrderStore(pool);
  const people = {} as Record<"manager" | "agent" | "support" | "viewer", string>;
  const as = <T>(who: keyof typeof people, work: (id: string) => Promise<T>) => runWithUser(people[who], () => work(people[who]));
  let ids: string[] = [];
  let foreign: string;

  const order = async (org: string, n: number) => {
    const customer = randomUUID();
    await client.query("insert into customers (id, organization_id, phone) values ($1, $2, $3)", [customer, org, `+2010000011${n}`]);
    const r = await client.query<{ id: string }>(
      `insert into orders (organization_id, order_number, customer_id, status, currency, channel, total_minor)
       values ($1, $2, $3, 'pending', 'EGP', 'manual', 1000) returning id`, [org, `TAG-${n}`, customer]);
    return r.rows[0]!.id;
  };
  const listed = async (tagIds?: string[]) =>
    as("agent", () => orders.list(ORG, { limit: 50, cursor: null, ...(tagIds ? { tagIds } : {}) }));

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = any($1::uuid[])", [[ORG, OTHER]]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'tag-test', 'T'), ($2, 'tag-other', 'O')", [ORG, OTHER]);
    people.manager = await addTestMember(client, ORG, "manager");
    people.agent = await addTestMember(client, ORG, "sales_agent");
    people.support = await addTestMember(client, ORG, "support");
    people.viewer = await addTestMember(client, ORG, "viewer");
    ids = [await order(ORG, 10), await order(ORG, 11), await order(ORG, 12)];
    foreign = await order(OTHER, 13);
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = any($1::uuid[])", [[ORG, OTHER]]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("managers keep the list; the same name twice is refused", async () => {
    const tag = await as("manager", (u) => service.create(ORG, "  Gift   wrap ", "info", u));
    expect(tag).toMatchObject({ name: "Gift wrap", tone: "info", archived: false, orders: 0 });
    await expect(as("manager", (u) => service.create(ORG, "gift wrap", "info", u))).rejects.toMatchObject({ code: "tag-name-taken" });
    await expect(as("agent", (u) => service.create(ORG, "Mine", "info", u))).rejects.toThrow(/row-level security/);
  });

  it("tags many orders at once, counts only real changes, and touches nothing else", async () => {
    const tag = await as("manager", (u) => service.create(ORG, "VIP", "warning", u));
    const before = (await client.query("select status, updated_at from orders where id = any($1::uuid[]) order by id", [ids])).rows;
    const first = await as("agent", (u) => service.apply(ORG, { orderIds: [ids[0]!, ids[1]!, foreign], add: [tag.id], remove: [] }, u));
    expect(first.added).toHaveLength(2);
    expect(first.missing).toBe(1);
    const again = await as("agent", (u) => service.apply(ORG, { orderIds: ids, add: [tag.id], remove: [] }, u));
    expect(again.added).toEqual([{ orderId: ids[2], tagId: tag.id }]);
    expect((await client.query("select status, updated_at from orders where id = any($1::uuid[]) order by id", [ids])).rows).toEqual(before);
    expect((await client.query("select 1 from order_tags where order_id = $1", [foreign])).rows).toEqual([]);
    await as("agent", (u) => service.apply(ORG, { orderIds: [ids[2]!], add: [], remove: [tag.id] }, u));
    expect((await listed([tag.id])).map((o) => o.id).sort()).toEqual([ids[0], ids[1]].sort());
    expect((await listed()).find((o) => o.id === ids[0])!.tags).toEqual([{ id: tag.id, name: "VIP", tone: "warning" }]);
    const summary = await as("agent", () => orders.summary(ORG, { tagIds: [tag.id] }));
    expect(summary.statuses.map((s) => s.count)).toEqual([2]);
  });

  it("an archived tag stays on its orders and can't be added to others", async () => {
    const tag = await as("manager", (u) => service.create(ORG, "Old", "neutral", u));
    await as("agent", (u) => service.apply(ORG, { orderIds: [ids[0]!], add: [tag.id], remove: [] }, u));
    await as("manager", () => service.change(ORG, tag.id, { archived: true, name: "Older" }));
    expect((await as("agent", () => service.forOrder(ORG, ids[0]!))).find((t) => t.id === tag.id)).toMatchObject({ name: "Older", archived: true });
    await expect(as("agent", (u) => service.apply(ORG, { orderIds: [ids[1]!], add: [tag.id], remove: [] }, u))).rejects.toMatchObject({ code: "tag-archived" });
    expect((await as("manager", () => service.change(ORG, tag.id, { archived: false }))).tag.archived).toBe(false);
  });

  it("a viewer can't tag, even past the server's check", async () => {
    const [tag] = await as("viewer", () => service.list(ORG));
    await expect(as("viewer", (u) => service.apply(ORG, { orderIds: ids, add: [tag!.id], remove: [] }, u))).rejects.toThrow(/row-level security/);
  });

  it("views are private until a manager shares one", async () => {
    const own = await as("agent", (u) => service.saveView(ORG, { name: "Cairo", query: "gov=EG-C", shared: false }, u, false));
    await expect(as("agent", (u) => service.saveView(ORG, { name: "cairo", query: "gov=EG-C", shared: false }, u, false))).rejects.toMatchObject({ code: "view-name-taken" });
    await expect(as("agent", (u) => service.saveView(ORG, { name: "All", query: "gov=EG-C", shared: true }, u, false))).rejects.toMatchObject({ code: "view-share-right" });
    await expect(as("agent", (u) => service.saveView(ORG, { name: "All", query: "gov=EG-C", shared: true }, u, true))).rejects.toThrow(/row-level security/);
    await expect(as("agent", (u) => service.saveView(ORG, { name: "S", query: "q=0101", shared: false }, u, false))).rejects.toMatchObject({ code: "view-empty" });
    const team = await as("manager", (u) => service.saveView(ORG, { name: "Team", query: "pay=cod", shared: true }, u, true));
    expect((await as("support", (u) => service.views(ORG, u))).map((v) => [v.name, v.mine])).toEqual([["Team", false]]);
    await expect(as("manager", (u) => service.deleteView(ORG, own.id, u, true))).rejects.toMatchObject({ code: "view-not-found" });
    await expect(as("agent", (u) => service.deleteView(ORG, team.id, u, false))).rejects.toMatchObject({ code: "view-not-found" });
    await as("agent", (u) => service.deleteView(ORG, own.id, u, false));
    await expect(service.saveView(ORG, { name: "Key", query: "pay=cod", shared: false }, null, false)).rejects.toMatchObject({ code: "view-person" });
  });
});
