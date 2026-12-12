import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FulfillmentService } from "../src/contexts/fulfillment/fulfillment/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** Fulfillment analytics on a known fixture: one order per stage, real pick and pack data. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000f0f01";
const H = 3_600_000;

describe.skipIf(!runDbTests)("fulfillment analytics", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const fulfillment = new FulfillmentService(pool, new TenantSettingsService(pool));
  const now = new Date();
  const ago = (h: number) => new Date(now.getTime() - h * H);
  let picker = "";
  let customer = "";
  let variant = "";
  const ids: Record<string, string> = {};

  async function order(name: string, status: string, createdHoursAgo: number, channel = "shopify") {
    const id = randomUUID();
    ids[name] = id;
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, channel, subtotal_minor, total_minor, created_at)
       values ($1, $2, $3, $4, $5, $6, 1000, 1000, $7)`,
      [id, ORG, `FF-${name}`, customer, status, channel, ago(createdHoursAgo)],
    );
    await client.query(
      `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
       values ($1, $2, $3, 'FF-SKU', 2, 500, 'EGP')`,
      [ORG, id, variant],
    );
    return id;
  }
  const event = (orderId: string, from: string | null, to: string, hoursAgo: number, actor: string | null = null) =>
    client.query(
      `insert into order_events (organization_id, order_id, event_type, from_status, to_status, actor_type, actor_id, created_at)
       values ($1, $2, 'status_changed', $3, $4, $5, $6, $7)`,
      [ORG, orderId, from, to, actor ? "user" : "system", actor, ago(hoursAgo)],
    );
  async function pick(orderId: string, startHoursAgo: number, finished: boolean, endHoursAgo = startHoursAgo) {
    const batch = (await client.query<{ id: string }>(
      "insert into pick_batches (organization_id, status) values ($1, 'open') returning id", [ORG])).rows[0]!.id;
    const orderLine = (await client.query<{ id: string }>(
      "select id from order_lines where order_id = $1 limit 1", [orderId])).rows[0]!.id;
    const line = (await client.query<{ id: string }>(
      `insert into pick_lines (organization_id, batch_id, order_id, order_line_id, variant_id, sku, quantity, picked_quantity, picked_by, picked_at)
       values ($1, $2, $3, $4, $5, 'FF-SKU', 2, $6, $7, $8) returning id`,
      [ORG, batch, orderId, orderLine, variant, finished ? 2 : 1, picker, finished ? ago(endHoursAgo) : null])).rows[0]!.id;
    await client.query(
      "insert into pick_events (organization_id, line_id, worker_id, quantity, picked_at) values ($1, $2, $3, $4, $5)",
      [ORG, line, picker, finished ? 2 : 1, ago(startHoursAgo)]);
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'ff-test', 'FF')", [ORG]);
    picker = await addTestMember(client, ORG, "warehouse");
    customer = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone) values ($1, '+201000000909') returning id", [ORG])).rows[0]!.id;
    const product = (await client.query<{ id: string }>(
      "insert into products (organization_id, name_ar, name_en) values ($1, 'م', 'P') returning id", [ORG])).rows[0]!.id;
    variant = (await client.query<{ id: string }>(
      "insert into variants (organization_id, product_id, sku) values ($1, $2, 'FF-SKU') returning id", [ORG, product])).rows[0]!.id;

    // Waiting for confirmation for 10h (SLA 4h): breached.
    const a = await order("confirm", "validated", 10);
    await event(a, "pending", "validated", 10);
    // Confirmed 1h ago, nobody started picking (SLA 6h): fine.
    const b = await order("startpick", "confirmed", 5);
    await event(b, "validated", "confirmed", 1);
    // Picking started 3h ago, not finished (SLA 2h): breached.
    const c = await order("picking", "allocated", 8);
    await event(c, "validated", "confirmed", 7);
    await pick(c, 3, false);
    // Full flow, delivered: confirm 1h after placing, pick 2h later for 1h, label, pack, ship, deliver.
    const d = await order("done", "delivered", 48, "web");
    await event(d, "validated", "confirmed", 47);
    await pick(d, 45, true, 44);
    await event(d, "allocated", "label_created", 43);
    await client.query("insert into pack_records (organization_id, order_id, packed_by, packed_at, photo_url) values ($1, $2, $3, $4, $5)", [ORG, d, picker, ago(42), "https://example.invalid/p.jpg"]);
    await event(d, "label_created", "shipped", 40);
    await event(d, "out_for_delivery", "delivered", 16);
    // Reopened: went on_hold twice.
    const e = await order("reopened", "on_hold", 20);
    await event(e, "validated", "on_hold", 19);
    await event(e, "on_hold", "validated", 18);
    await event(e, "validated", "on_hold", 17);
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("puts every open order in its stage with step age and SLA verdict", async () => {
    const live = await fulfillment.live(ORG, now);
    const by = (n: string) => live.find((o) => o.orderId === ids[n])!;
    expect(by("confirm")).toMatchObject({ stage: "confirm", breached: true, items: 2 });
    expect(by("confirm").stepAgeHours).toBeCloseTo(10, 0);
    expect(by("startpick")).toMatchObject({ stage: "start_pick", breached: false });
    expect(by("picking")).toMatchObject({ stage: "picking", breached: true });
    expect(live.find((o) => o.orderId === ids.done)).toBeUndefined(); // delivered is done
  });

  it("the bottlenecks board and the breached list with reasons", async () => {
    const board = await fulfillment.bottlenecks(ORG, now);
    const card = (s: string) => board.cards.find((c) => c.stage === s)!;
    expect(card("confirm")).toMatchObject({ count: 1, breached: 1, oldestOrderNumber: "FF-confirm" });
    expect(card("picking").action.en).toMatch(/reassign/);
    const breaches = await fulfillment.breaches(ORG, now);
    expect(breaches.map((b) => b.orderNumber)).toEqual(["FF-confirm", "FF-picking"]);
    expect(breaches[0]!.overByHours).toBeCloseTo(6, 0);
  });

  it("a per-channel SLA overrides the default", async () => {
    await fulfillment.saveSla(ORG, { hours: { start_pick: 6 }, channels: { shopify: { start_pick: 0.5 } } });
    const live = await fulfillment.live(ORG, now);
    expect(live.find((o) => o.orderId === ids.startpick)).toMatchObject({ breached: true, limitHours: 0.5 });
    await fulfillment.saveSla(ORG, {});
  });

  it("stage timings from real events, and reopened orders", async () => {
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const t = await fulfillment.stageTimings(ORG, { from: day(ago(72)), to: day(now) });
    const s = (k: string) => t.stages.find((x) => x.key === k)!;
    expect(s("placed_to_confirmed").p50Hours).toBeCloseTo(1, 0); // the delivered order: 48h → 47h
    expect(s("picking")).toMatchObject({ orders: 1, p50Hours: 1 });
    expect(s("shipped_to_delivered").p50Hours).toBe(24);
    expect(s("placed_to_delivered").p50Hours).toBe(32);
    expect(t.reopenedOrders).toBe(1);
  });

  it("transitions with dwell time, and the picker score", async () => {
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const r = { from: day(ago(72)), to: day(now) };
    const tr = await fulfillment.transitions(ORG, r);
    const delivered = tr.find((x) => x.orderNumber === "FF-done" && x.to === "delivered")!;
    expect(delivered.dwellSeconds).toBe(24 * 3600);
    const team = await fulfillment.team(ORG, r);
    expect(team.pickers[0]).toMatchObject({ orders: 2, units: 3, missingUnits: 0 });
    expect(team.pickers[0]!.score).toBe(2 * 10 + 3 * 0.5);
    expect(team.packers[0]).toMatchObject({ packed: 1, medianPackMinutes: 120 });
  });

  it("CSV is formula-safe and keeps Arabic", async () => {
    const { toCsv } = await import("../src/contexts/fulfillment/fulfillment/service");
    const csv = toCsv(["a", "b"], [["=cmd()", "مستني"], [-5, null]]);
    expect(csv).toContain("'=cmd()");
    expect(csv).toContain("مستني");
    expect(csv).toContain("-5,");
  });

  it("the board puts problems in their own lanes, never hidden in New", async () => {
    await client.query(
      `insert into exceptions (organization_id, order_id, reason_code, status, due_at)
       values ($1, $2, 'INSUFFICIENT_STOCK', 'open', now() + interval '1 day')`, [ORG, ids.confirm]);
    const board = await fulfillment.board(ORG);
    const lane = (l: string) => board.lanes.find((x) => x.lane === l)!;
    expect(lane("item_problem").cards.map((c) => c.orderNumber)).toEqual(["FF-confirm"]);
    expect(lane("new").cards.map((c) => c.orderNumber)).not.toContain("FF-confirm");
    expect(lane("other_problem").cards.map((c) => c.orderNumber)).toContain("FF-reopened"); // on hold
    expect(lane("preparing").total).toBe(2);
    expect(lane("completed").cards.map((c) => c.orderNumber)).toEqual(["FF-done"]); // finished in the last 3 days
  });
});
