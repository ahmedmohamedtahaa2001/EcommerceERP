import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ExceptionService } from "../src/contexts/sales/orders/exception-service";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { addTestMember } from "./helpers/act-as";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000001401";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
let store: PgExceptionStore;
let orderId: string;
let userId: string;

async function cleanup() {
  await client.query("delete from exceptions where organization_id = $1", [tenantA]);
  await client.query("delete from order_lines where organization_id = $1", [tenantA]);
  await client.query("delete from payments where organization_id = $1", [tenantA]);
  await client.query("delete from orders where organization_id = $1", [tenantA]);
  await client.query("delete from order_number_counters where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from memberships where organization_id = $1", [tenantA]);
  await client.query("delete from customers where organization_id = $1", [tenantA]);
  await client.query("delete from users where email = $1", [
    "exc-store-owner@example.com",
  ]);
}

describe.skipIf(!runDbTests)("PgExceptionStore against Postgres", () => {
  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'exc-store-a', 'Exception Store A')",
      [tenantA],
    );
    const customerId = randomUUID();
    await client.query(
      `insert into customers (id, organization_id, phone) values ($1, $2, '+201000000000')`,
      [customerId, tenantA],
    );
    orderId = randomUUID();
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, currency)
       values ($1, $2, 'OP-90001', $3, 'pending', 'EGP')`,
      [orderId, tenantA, customerId],
    );
    userId = randomUUID();
    await client.query(
      `insert into users (id, email, full_name) values ($1, 'exc-store-owner@example.com', 'Exc Owner')`,
      [userId],
    );
    store = new PgExceptionStore(pool);
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.end();
    await pool.end();
  });

  it("rejects an insert with no due_at at the database level", async () => {
    await expect(
      client.query(
        `insert into exceptions (organization_id, order_id, reason_code) values ($1, $2, 'ADDRESS_INCOMPLETE')`,
        [tenantA, orderId],
      ),
    ).rejects.toThrow(/null value in column "due_at"/);
  });

  it("creates, lists, assigns, and resolves an exception", async () => {
    const dueAt = new Date(Date.now() + 60_000);
    const created = await store.create(
      tenantA,
      orderId,
      "ADDRESS_INCOMPLETE",
      dueAt,
      {
        note: "test",
      },
    );
    expect(created.status).toBe("open");
    expect(created.dueAt.getTime()).toBe(dueAt.getTime());

    const listed = await store.list(tenantA, { status: "open" });
    expect(listed.map((e) => e.id)).toContain(created.id);

    await addTestMember(client, tenantA, "support", userId);
    const assigned = await store.assign(tenantA, created.id, userId);
    expect(assigned?.ownerId).toBe(userId);

    const resolved = await store.resolve(tenantA, created.id, "fixed manually");
    expect(resolved).toBe(true);

    const refetched = await store.getById(tenantA, created.id);
    expect(refetched?.status).toBe("resolved");
    expect(refetched?.resolution).toBe("fixed manually");

    // Resolving again is a no-op, not an error.
    const resolvedAgain = await store.resolve(
      tenantA,
      created.id,
      "fixed again",
    );
    expect(resolvedAgain).toBe(false);
  });

  it("claimOverdue only claims open, past-due, not-yet-notified exceptions, and writes an outbox event", async () => {
    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);

    const overdueOne = await store.create(
      tenantA,
      orderId,
      "ADDRESS_INCOMPLETE",
      past,
    );
    await store.create(tenantA, orderId, "INVALID_PHONE", future); // not due yet
    const alreadyResolved = await store.create(
      tenantA,
      orderId,
      "PRODUCT_NOT_FOUND",
      past,
    );
    await store.resolve(tenantA, alreadyResolved.id, "handled");

    const claimed = await store.claimOverdue(tenantA, new Date());
    expect(claimed.map((e) => e.id)).toEqual([overdueOne.id]);
    expect(claimed[0]?.overdueNotifiedAt).not.toBeNull();

    // Running the sweep again claims nothing new.
    const claimedAgain = await store.claimOverdue(tenantA, new Date());
    expect(claimedAgain).toEqual([]);

    const outboxRow = await client.query<{ event_type: string }>(
      `select event_type from outbox_events
        where organization_id = $1 and event_type = 'exception.overdue'
          and payload->>'id' = $2`,
      [tenantA, overdueOne.id],
    );
    expect(outboxRow.rows).toHaveLength(1);
  });

  it("says whom a problem waits for, without touching its limit (G24)", async () => {
    const service = new ExceptionService({ store, clock: { now: () => new Date() } });
    const due = new Date(Date.now() + 3_600_000);
    const e = await store.create(tenantA, orderId, "OTHER", due);
    const set = await service.setWaiting(tenantA, e.id, "courier");
    expect(set).toMatchObject({ waitingFor: "courier", status: "open", dueAt: due });
    // The same answer again keeps the date it started; another one starts anew.
    expect((await service.setWaiting(tenantA, e.id, "courier")).waitingSince).toEqual(set.waitingSince);
    const ids = async (waitingFor: "courier" | "customer" | "none") => (await store.list(tenantA, { status: "open", waitingFor })).map((x) => x.id);
    expect(await ids("courier")).toContain(e.id);
    expect(await ids("customer")).not.toContain(e.id);
    expect(await service.setWaiting(tenantA, e.id, null)).toMatchObject({ waitingFor: null, waitingSince: null });
    expect(await ids("none")).toContain(e.id);
    await expect(service.setWaiting(tenantA, e.id, "nobody")).rejects.toThrow("waitingFor must be");
    await expect(service.setWaiting(tenantA, e.id, undefined)).rejects.toThrow("waitingFor must be");
    await store.resolve(tenantA, e.id, "done");
    await expect(service.setWaiting(tenantA, e.id, "staff")).rejects.toThrow();
    expect((await store.getById(tenantA, e.id))!.waitingFor).toBeNull();
  });
});
