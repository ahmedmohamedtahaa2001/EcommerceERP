import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MAX_INBOX_ATTEMPTS } from "../src/contexts/integration/webhook-inbox/rules";
import { InboxService } from "../src/contexts/integration/webhook-inbox/service";
import { InboxRetryLater, type InboxEvent } from "../src/contexts/integration/webhook-inbox/types";
import { InboxWorker } from "../src/contexts/integration/webhook-inbox/worker";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;
const tenantId = "00000000-0000-4000-8000-00000000c7b9";

describe.skipIf(!runDbTests)("Webhook inbox (DB): stored once, processed in the background, retried, never lost", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const inbox = new InboxService(pool, () => 0.5);
  const due = () => client.query(`update integration_inbox set next_attempt_at = now() - interval '1 second' where organization_id = $1`, [tenantId]);
  const row = async (deliveryId: string) =>
    (await client.query<{ status: string; attempts: number; last_error: string | null }>(
      `select status, attempts, last_error from integration_inbox where organization_id = $1 and delivery_id = $2`,
      [tenantId, deliveryId],
    )).rows[0]!;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from integration_inbox where organization_id = $1", [tenantId]);
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'inbox-test', 'inbox-test')", [tenantId]);
  });
  afterAll(async () => {
    await client.query("delete from integration_inbox where organization_id = $1", [tenantId]);
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  it("stores a delivery once, however often it is sent", async () => {
    const input = { provider: "shopify" as const, topic: "orders/create", deliveryId: "d-1", externalResourceId: "1", payload: { id: 1 } };
    expect((await inbox.enqueue(tenantId, input)).duplicate).toBe(false);
    expect((await inbox.enqueue(tenantId, input)).duplicate).toBe(true);
    const n = await client.query("select count(*)::int as n from integration_inbox where organization_id = $1 and delivery_id = 'd-1'", [tenantId]);
    expect(n.rows[0].n).toBe(1);
  });

  it("processes it once and marks it processed", async () => {
    const seen: InboxEvent[] = [];
    const worker = new InboxWorker(inbox, { "shopify:orders/create": async (e) => void seen.push(e) });
    await worker.drain();
    expect(seen.map((e) => e.deliveryId)).toContain("d-1");
    expect((await row("d-1")).status).toBe("processed");
    await worker.drain();
    expect(seen.filter((e) => e.deliveryId === "d-1")).toHaveLength(1);
  });

  it("retries a failing delivery later, and gives up (dead) after the last try; a person can retry it", async () => {
    await inbox.enqueue(tenantId, { provider: "bosta", topic: "delivery-state", deliveryId: "d-2", payload: {} });
    let calls = 0;
    const worker = new InboxWorker(inbox, { "bosta:delivery-state": async () => { calls += 1; throw new Error("boom"); } });
    await worker.drain();
    expect(await row("d-2")).toMatchObject({ status: "failed", attempts: 1, last_error: "boom" });
    await worker.drain(); // not due yet
    expect(calls).toBe(1);
    for (let i = 1; i < MAX_INBOX_ATTEMPTS; i += 1) {
      await due();
      await worker.drain();
    }
    expect(await row("d-2")).toMatchObject({ status: "dead", attempts: MAX_INBOX_ATTEMPTS });
    expect((await inbox.counts(tenantId)).dead).toBe(1);
    const id = (await inbox.list(tenantId, { status: "dead" }))[0]!.id;
    expect(await inbox.retry(tenantId, id)).toBe(true);
    const ok = new InboxWorker(inbox, { "bosta:delivery-state": async () => undefined });
    await ok.drain();
    expect((await row("d-2")).status).toBe("processed");
  });

  it("a handler that must wait (busy lock) does not use up an attempt", async () => {
    await inbox.enqueue(tenantId, { provider: "bosta", topic: "delivery-state", deliveryId: "d-3", payload: {} });
    const worker = new InboxWorker(inbox, { "bosta:delivery-state": async () => { throw new InboxRetryLater("busy", 5_000); } });
    await worker.drain();
    expect(await row("d-3")).toMatchObject({ status: "failed", attempts: 0 });
  });

  it("takes back a delivery a crashed worker left in processing", async () => {
    await inbox.enqueue(tenantId, { provider: "bosta", topic: "delivery-state", deliveryId: "d-4", payload: {} });
    await client.query(
      `update integration_inbox set status = 'processing', claimed_at = now() - interval '1 hour' where organization_id = $1 and delivery_id = 'd-4'`,
      [tenantId],
    );
    expect(await inbox.reclaimStale()).toBeGreaterThanOrEqual(1);
    expect((await row("d-4")).status).toBe("failed");
  });
});
