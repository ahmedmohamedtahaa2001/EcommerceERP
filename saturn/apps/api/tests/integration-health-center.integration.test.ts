import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { healthMetricsResponseSchema, healthOverviewResponseSchema, healthRunsResponseSchema } from "@saturn/contracts";

import { IntegrationHealthCenterService } from "../src/contexts/integration/health/center-service";
import { SyncService } from "../src/contexts/integration/sync/sync-service";
import { syncLockKey } from "../src/contexts/integration/sync/tenant-lock";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runAsServer, runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/**
 * Integration Health Center reads against a real database: connection and
 * sync kept apart, freshness per area, repeated failures, the active run by
 * its lock, history paging and filters, metrics, hidden counts, and that one
 * business never sees another's health.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const A = "00000000-0000-4000-8000-00000000ac01";
const B = "00000000-0000-4000-8000-00000000ac02";
const HOUR = 3_600_000;

const ok = (name: string) => ({ name, status: "success", durationMs: 100, summary: "1 read", error: null });
const bad = (name: string, error = "Shopify said no") => ({ name, status: "failed", durationMs: 100, summary: "", error });
const SHOPIFY_FULL = ["edits", "products", "costs", "orders", "customers", "order-status", "stock"];

describe.skipIf(!runDbTests)("Integration Health Center (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const lockClient = new Client({ connectionString: databaseUrl });
  const noop = { publish: async () => undefined, changed: () => undefined } as never;
  const sync = new SyncService({ pool, events: noop, audit: { record: async () => undefined } as never });
  const center = new IntegrationHealthCenterService({
    pool,
    observe: (t) => sync.observe(t),
    nextScheduledAt: async () => null,
  });
  let ownerA = "";
  let managerA = "";
  let ownerB = "";
  const runIds: Record<string, string> = {};

  async function run(
    org: string,
    key: string,
    hoursAgo: number,
    status: string,
    steps: object[],
    options: { error?: string; durationMs?: number; trigger?: string; finished?: boolean } = {},
  ) {
    const started = new Date(Date.now() - hoursAgo * HOUR);
    const finished = options.finished === false ? null : new Date(started.getTime() + (options.durationMs ?? 60_000));
    const r = await client.query<{ id: string }>(
      `insert into sync_runs (organization_id, trigger, status, started_at, finished_at, duration_ms, steps, error)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) returning id`,
      [org, options.trigger ?? "scheduled", status, started, finished, finished ? (options.durationMs ?? 60_000) : null, JSON.stringify(steps), options.error ?? null],
    );
    runIds[key] = r.rows[0]!.id;
  }

  beforeAll(async () => {
    await client.connect();
    await lockClient.connect();
    for (const [id, slug] of [[A, "hc-a"], [B, "hc-b"]] as const) {
      await client.query("delete from organizations where id = $1", [id]);
      await client.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [id, slug]);
    }
    ownerA = await addTestMember(client, A, "owner");
    managerA = await addTestMember(client, A, "manager");
    ownerB = await addTestMember(client, B, "owner");
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret,
                                        orders_pulled_at, products_pulled_at, orders_history_done)
       values ($1, 'hc-a.myshopify.com', 's', true, 'client_credentials', 'id', 'secret', now() - interval '1 hour', now() - interval '5 hours', false)`,
      [A],
    );
    await client.query(
      `insert into bosta_connections (organization_id, api_key, webhook_secret, last_synced_at) values ($1, 'k', 's', now() - interval '20 minutes')`,
      [A],
    );
    // Five hours ago everything worked; since then products failed three times in a row.
    await run(A, "allGood", 5, "success", [...SHOPIFY_FULL.map(ok), ok("deliveries"), ok("order-history")], { durationMs: 600_000 });
    for (const [i, h] of [3, 2, 1].entries()) {
      await run(A, `partial${i}`, h, "partial", [...SHOPIFY_FULL.map((s) => (s === "products" ? bad(s) : ok(s))), ok("deliveries"), ok("order-history")], {
        durationMs: 300_000 + i * 60_000,
      });
    }
    // A targeted orders run (store webhook) and two interruptions, one stored the old way.
    await run(A, "targeted", 0.5, "success", [ok("edits"), ok("orders")], { durationMs: 5_000, trigger: "change" });
    await run(A, "interrupted", 8, "interrupted", [], { error: "Interrupted: the server stopped" });
    await run(A, "legacyInterrupted", 9, "failed", [], { error: "Interrupted (the server restarted)." });
    // Org B has one run of its own.
    await run(B, "bOnly", 1, "success", [ok("products")]);
    // Problems waiting: a failed edit, a dead Bosta webhook, a failed order import.
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, status, attempts, last_error, done_at)
       values ($1, 'order', gen_random_uuid(), 'failed', 5, 'nope', null)`,
      [A],
    );
    await client.query(
      `insert into integration_inbox (organization_id, provider, topic, delivery_id, payload, status, attempts)
       values ($1, 'bosta', 'delivery-state', 'hc-1', '{}', 'dead', 8)`,
      [A],
    );
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, status, payload) values ($1, '1', 'failed', '{}')`,
      [A],
    );
  });

  afterAll(async () => {
    for (const id of [A, B]) await client.query("delete from organizations where id = $1", [id]);
    await removeTestMembers(client);
    await lockClient.end();
    await client.end();
    await pool.end();
  });

  it("keeps the connection and the sync apart, and finds each problem", async () => {
    const o = await runWithUser(ownerA, () => center.overview(A, true));
    expect(() => healthOverviewResponseSchema.parse(o)).not.toThrow();
    const shop = o.providers.find((p) => p.provider === "shopify")!;
    // The link works …
    expect(shop.connection).toMatchObject({ state: "connected", identity: "hc-a.myshopify.com" });
    // … but the last full sync was partial, and products failed three times in a row.
    expect(shop.state).toBe("attention");
    expect(shop.sync.state).toBe("partial");
    expect(shop.sync.failedSteps).toEqual(["products"]);
    const products = shop.freshness.find((d) => d.domain === "products")!;
    expect(products).toMatchObject({ level: "late", failureStreak: 3, lastAttemptStatus: "failed", lastSuccessRunId: runIds.allGood });
    expect(products.sourceReadUpTo).not.toBeNull();
    // Orders were refreshed half an hour ago by a targeted run: fresh.
    expect(shop.freshness.find((d) => d.domain === "orders")).toMatchObject({ level: "fresh", lastSuccessRunId: runIds.targeted });
    const categories = o.issues.map((i) => `${i.provider}:${i.category}`);
    expect(categories).toEqual(
      expect.arrayContaining([
        "shopify:repeated-failure",
        "shopify:sync-partial",
        "shopify:data-late",
        "shopify:failed-edits",
        "shopify:failed-imports",
        "bosta:dead-webhooks",
      ]),
    );
    expect(o.issues.find((i) => i.category === "repeated-failure")).toMatchObject({ count: 3, domain: "products" });
    // Bosta: own pass 20 minutes ago, fresh, but a webhook gave up.
    const bosta = o.providers.find((p) => p.provider === "bosta")!;
    expect(bosta.freshness[0]).toMatchObject({ domain: "deliveries", level: "fresh" });
    expect(bosta.state).toBe("attention");
    expect(bosta.pending.editsFailed).toBeNull();
    expect(o.summary).toMatchObject({ integrations: 2, connected: 2, needingAttention: 2, activeRuns: 0, failedItems: 3 });
    // The dead-letter queue has no producers: not reported at all.
    expect(o).not.toHaveProperty("deadLetters");
    // Deliveries are fresh thanks to Bosta's own refresh, and say so.
    expect(bosta.freshness[0]!.lastSuccessSource).toBe("bosta-refresh");
    expect(shop.freshness.find((d) => d.domain === "orders")!.lastSuccessSource).toBe("sync-run");
    expect(shop.sync.skippedSteps).toEqual([]);
  });

  it("says unknown counts are hidden (null), never 0, for a role without settings:manage", async () => {
    const o = await runWithUser(managerA, () => center.overview(A, false));
    expect(o.visibility).toEqual({ webhooks: false });
    const bosta = o.providers.find((p) => p.provider === "bosta")!;
    expect(bosta.pending.webhooksDead).toBeNull();
    expect(bosta.state).toBe("unknown");
    expect(o.summary.failedItems).toBeNull();
    expect(o.issues.map((i) => i.category)).not.toContain("dead-webhooks");
  });

  it("hides webhooks from a caller without settings:write even where row security would not (API keys)", async () => {
    // An API key runs with no user, so row security alone would show every row.
    const o = await runAsServer(() => center.overview(A, false));
    expect(o.visibility.webhooks).toBe(false);
    expect(o.providers.find((p) => p.provider === "bosta")!.pending.webhooksDead).toBeNull();
    expect(o.providers.find((p) => p.provider === "bosta")!.state).toBe("unknown");
  });

  it("reports a run as active only while its lock is held, however old", async () => {
    await run(A, "running", 6, "running", [], { finished: false });
    let o = await runWithUser(ownerA, () => center.overview(A, true));
    expect(o.sync.activeRun).toBeNull();
    expect(o.summary.activeRuns).toBe(0);
    let page = await runWithUser(ownerA, () => center.runs(A, { status: ["running"] }));
    expect(page.items[0]).toMatchObject({ id: runIds.running, lockHeld: false });

    await lockClient.query("select pg_advisory_lock(hashtext($1))", [syncLockKey(A)]);
    try {
      o = await runWithUser(ownerA, () => center.overview(A, true));
      expect(o.sync.activeRun?.id).toBe(runIds.running);
      expect(o.summary.activeRuns).toBe(1);
      expect(o.providers.map((p) => p.sync.state)).toEqual(["running", "running"]);
      page = await runWithUser(ownerA, () => center.runs(A, { status: ["running"] }));
      expect(page.items[0]).toMatchObject({ lockHeld: true, kind: "unknown" });
    } finally {
      await lockClient.query("select pg_advisory_unlock(hashtext($1))", [syncLockKey(A)]);
      await client.query("delete from sync_runs where id = $1", [runIds.running]);
    }
  });

  it("pages the history on the server without gaps or repeats, and filters it", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await runWithUser(ownerA, () => center.runs(A, { limit: 2, ...(cursor ? { cursor } : {}) }));
      expect(() => healthRunsResponseSchema.parse(page)).not.toThrow();
      seen.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);

    const interrupted = await runWithUser(ownerA, () => center.runs(A, { status: ["interrupted"] }));
    expect(interrupted.items.map((r) => r.id).sort()).toEqual([runIds.interrupted, runIds.legacyInterrupted].sort());
    expect(interrupted.items.every((r) => r.status === "interrupted")).toBe(true);

    const failed = await runWithUser(ownerA, () => center.runs(A, { status: ["failed"] }));
    expect(failed.items).toHaveLength(0);

    const manual = await runWithUser(ownerA, () => center.runs(A, { trigger: ["change"] }));
    expect(manual.items.map((r) => [r.id, r.kind])).toEqual([[runIds.targeted, "targeted"]]);

    // Bosta's history leaves out the targeted Shopify-only run.
    const bosta = await runWithUser(ownerA, () => center.runs(A, { provider: "bosta" }));
    expect(bosta.items.map((r) => r.id)).not.toContain(runIds.targeted);

    await expect(runWithUser(ownerA, () => center.runs(A, { cursor: "garbage" }))).rejects.toThrow(/cursor/);
  });

  it("measures success rate over finished runs, durations over full runs only", async () => {
    const m = await runWithUser(ownerA, () => center.metrics(A, { tz: "Africa/Cairo" }));
    expect(() => healthMetricsResponseSchema.parse(m)).not.toThrow();
    expect(m.days).toHaveLength(14);
    expect(m.totals).toMatchObject({ success: 2, partial: 3, failed: 0, interrupted: 2, running: 0 });
    expect(m.totals.successRate).toBeCloseTo(2 / 7);
    // The 5-second targeted run is not a full run.
    expect(m.totals.full.runs).toBe(4);
    expect(m.totals.full.maxMs).toBe(600_000);
    expect(m.steps.find((s) => s.step === "products")).toMatchObject({ attempts: 4, failed: 3, provider: "shopify" });
    expect(m.steps.find((s) => s.step === "deliveries")).toMatchObject({ provider: "bosta", failed: 0 });
    await expect(runWithUser(ownerA, () => center.metrics(A, { from: "2026-01-01", to: "2026-12-31" }))).rejects.toThrow(/days/);
  });

  it("never shows one business another business's health", async () => {
    // Org B's owner asking for org A: row security hides every row.
    const runs = await runWithUser(ownerB, () => center.runs(A, {}));
    expect(runs.items).toHaveLength(0);
    expect(await runWithUser(ownerB, () => center.run(A, runIds.allGood!))).toBeNull();
    const m = await runWithUser(ownerB, () => center.metrics(A, {}));
    expect(m.totals.runs).toBe(0);
    // Asking for A's overview: none of A's links, runs, edits or webhooks.
    const other = await runWithUser(ownerB, () => center.overview(A, true));
    expect(other.providers.map((p) => p.connection.state)).toEqual(["not-set-up", "not-set-up"]);
    expect(other.issues).toEqual([]);
    expect(other.sync.lastCompletedRun).toBeNull();
    expect(other.summary.failedItems ?? 0).toBe(0);
    // Filters cannot widen the view either.
    expect((await runWithUser(ownerB, () => center.runs(A, { status: ["success", "partial"], provider: "shopify" }))).items).toHaveLength(0);
    // Their own overview has only their own run and no links.
    const own = await runWithUser(ownerB, () => center.overview(B, true));
    expect(own.providers.map((p) => p.connection.state)).toEqual(["not-set-up", "not-set-up"]);
    expect(own.issues).toEqual([]);
    const ownRuns = await runWithUser(ownerB, () => center.runs(B, {}));
    expect(ownRuns.items.map((r) => r.id)).toEqual([runIds.bOnly]);
    // Asking for B's run inside A's business finds nothing either.
    expect(await runWithUser(ownerA, () => center.run(A, runIds.bOnly!))).toBeNull();
  });

  it("background work (no user) sees everything for the business it names", async () => {
    const o = await runAsServer(() => center.overview(A, true));
    expect(o.visibility.webhooks).toBe(true);
  });

  it("names steps a full sync skipped, and flags repeated failures of steps outside the measured areas", async () => {
    const steps = SHOPIFY_FULL.map((s) => (s === "order-status" ? { name: s, status: "skipped", durationMs: 0, summary: "", error: null } : ok(s)));
    for (const h of [0.4, 0.3, 0.2]) {
      await run(A, `skip${h}`, h, "partial", [...steps, ok("deliveries"), bad("order-history", "history page failed")]);
    }
    try {
      const o = await runWithUser(ownerA, () => center.overview(A, true));
      const shop = o.providers.find((p) => p.provider === "shopify")!;
      expect(shop.sync.skippedSteps).toEqual(["order-status"]);
      const repeated = o.issues.filter((i) => i.category === "repeated-failure").map((i) => i.id);
      expect(repeated).toContain("repeated-failure:shopify:order-history");
      // A skipped step is not a failure.
      expect(o.issues.flatMap((i) => i.steps)).not.toContain("order-status");
    } finally {
      await client.query("delete from sync_runs where id = any($1::uuid[])", [[runIds["skip0.4"], runIds["skip0.3"], runIds["skip0.2"]]]);
    }
  });
});
