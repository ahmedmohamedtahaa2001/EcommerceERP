import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { migrate } from "../src/infrastructure/supabase/migrate";

/**
 * The migration on a database that already holds wrongly collected payments.
 * It needs the schema as it was before, so it works in a throwaway database
 * on the same server: a copy of COD_MIGRATION_TEMPLATE (default "clean") when
 * that exists and is older than the migration, otherwise built from the
 * earlier migration files. Skipped where the user may not create databases.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const template = process.env.COD_MIGRATION_TEMPLATE ?? "clean";
const NAME = "20261229000100_cod_partial_collection.sql";
const dir = fileURLToPath(new URL("../../../supabase/migrations", import.meta.url));
const path = join(dir, NAME);
if (!/^[a-z0-9_]+$/.test(template)) throw new Error("COD_MIGRATION_TEMPLATE must be a plain database name");

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("COD partial collection migration (DB)", () => {
  const admin = new Client({ connectionString: databaseUrl });
  const database = `codmig_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const url = new URL(databaseUrl);
  url.pathname = `/${database}`;
  let db: Client | null = null;
  const org = randomUUID();
  let customer: string;

  const open = async () => {
    const c = new Client({ connectionString: url.href });
    await c.connect();
    return c;
  };

  beforeAll(async () => {
    await admin.connect();
    const allowed = await admin.query<{ ok: boolean }>("select rolcreatedb or rolsuper as ok from pg_roles where rolname = current_user");
    if (!allowed.rows[0]?.ok) return;
    try {
      await admin.query(`create database ${database} template ${template}`);
      db = await open();
      const { rowCount } = await db.query("select 1 from information_schema.columns where table_name = 'payments' and column_name = 'collected_minor'");
      const ready = await db.query<{ t: string | null }>("select to_regclass('public.payments')::text as t");
      if (rowCount || !ready.rows[0]!.t) throw new Error("the template is not the schema before this migration");
    } catch {
      // No such template, one in use, or one too new: build the earlier schema.
      await db?.end();
      await admin.query(`drop database if exists ${database}`);
      await admin.query(`create database ${database} template template0`);
      db = await open();
      const earlier = mkdtempSync(join(tmpdir(), "codmig-"));
      try {
        for (const f of readdirSync(dir)) if (f.endsWith(".sql") && f < NAME) copyFileSync(join(dir, f), join(earlier, f));
        await migrate(db, earlier);
      } finally {
        rmSync(earlier, { recursive: true, force: true });
      }
    }
    await db.query("insert into organizations (id, slug, name) values ($1, 'mig', 'Mig')", [org]);
    customer = (await db.query<{ id: string }>("insert into customers (organization_id, phone) values ($1, '+201000000300') returning id", [org])).rows[0]!.id;
  }, 120_000);
  afterAll(async () => {
    await db?.end();
    await admin.query(`drop database if exists ${database}`);
    await admin.end();
  });
  beforeEach((ctx) => {
    if (!db) ctx.skip(); // this database user may not create databases
    expect(existsSync(path), `${NAME} exists`).toBe(true);
  });

  const line = async (orderId: string, amount: number, currency = "EGP", hash: string = randomUUID()) => {
    const f = (await db!.query<{ id: string }>(
      "insert into settlement_files (organization_id, file_hash, carrier, line_count) values ($1, $2, 'bosta', 1) returning id", [org, hash])).rows[0]!.id;
    await db!.query(
      "insert into settlement_lines (organization_id, file_id, tracking_number, order_id, amount_minor, currency) values ($1, $2, 'T', $3, $4, $5)",
      [org, f, orderId, amount, currency]);
  };
  const paymentFor = async (due: number, status: string, method = "cod", total = due) => {
    const id = randomUUID();
    await db!.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, $2, $5, $3, 'delivered', $4, $4)`,
      [id, org, customer, total, `M-${id}`]);
    await db!.query(
      `insert into payments (organization_id, order_id, method, amount_minor, currency, status, collected_at)
       values ($1, $2, $3, $4, 'EGP', $5::text, case when $5::text = 'collected' then timestamptz '2026-12-01 10:00Z' end)`, [org, id, method, due, status]);
    return id;
  };
  const read = async (orderId: string) =>
    (await db!.query("select id, status, collected_minor, collected_at from payments where order_id = $1", [orderId])).rows[0];

  it("stops on a file imported twice, and changes nothing", async () => {
    await db!.query("begin"); // as the runner does: one transaction per file
    const id = await paymentFor(50_000, "collected");
    await line(id, 25_000, "EGP", "same");
    await line(id, 25_000, "EGP", "same");
    await db!.query("commit");
    await db!.query("begin");
    await expect(db!.query(readFileSync(path, "utf8"))).rejects.toThrow(/imported more than once/);
    await db!.query("rollback");
    const { rows } = await db!.query("select status, to_jsonb(p) ? 'collected_minor' as migrated from payments p where order_id = $1", [id]);
    expect(rows).toEqual([{ status: "collected", migrated: false }]);
    expect((await db!.query("select 1 from audit_log")).rowCount).toBe(0);
    // A person decides which copy counts; here, neither.
    await db!.query("delete from settlement_lines");
    await db!.query("delete from settlement_files");
    await db!.query("delete from orders");
    await db!.query("delete from payments");
  });

  it("corrects and audits falsely collected payments, and leaves the rest as they were", async () => {
    const short = await paymentFor(50_000, "collected");
    await line(short, 30_000);
    const feeOnly = await paymentFor(50_000, "collected");
    await line(feeOnly, 0);
    const dollars = await paymentFor(50_000, "collected");
    await line(dollars, 50_000, "USD");
    const noEvidence = await paymentFor(50_000, "collected");
    const nothingDue = await paymentFor(0, "collected");
    const full = await paymentFor(50_000, "collected");
    await line(full, 20_000);
    await line(full, 30_000);
    const behind = await paymentFor(50_000, "pending");
    await line(behind, 10_000);
    const failed = await paymentFor(50_000, "failed");
    await line(failed, 50_000);
    const untouched = await paymentFor(50_000, "pending");
    const prepaid = await paymentFor(50_000, "collected", "prepaid");

    // Its due was never repaired to the order's total: a person must look.
    const stale = await paymentFor(50_000, "pending", "cod", 45_000);
    await line(stale, 45_000);

    const warnings: string[] = [];
    db!.on("notice", (n) => { if (n.severity === "WARNING") warnings.push(n.message ?? ""); });
    await db!.query("begin");
    await db!.query(readFileSync(path, "utf8"));
    expect((await db!.query<{ lock_timeout: string }>("show lock_timeout")).rows[0]!.lock_timeout, "a busy table makes it give up").not.toBe("0");
    await db!.query("commit");
    expect((await db!.query<{ lock_timeout: string }>("show lock_timeout")).rows[0]!.lock_timeout, "only for this migration").toBe("0");
    expect(warnings).toEqual([expect.stringMatching(/(^|\D)1(\D|$)/)]);
    expect(await read(stale)).toMatchObject({ status: "partially_collected", collected_minor: 45_000 });
    expect((await db!.query("select amount_minor from payments where order_id = $1", [stale])).rows[0]).toEqual({ amount_minor: 50_000 });

    expect(await read(short)).toMatchObject({ status: "partially_collected", collected_minor: 30_000, collected_at: null });
    for (const id of [feeOnly, dollars, noEvidence, nothingDue]) {
      expect(await read(id)).toMatchObject({ status: "pending", collected_minor: 0, collected_at: null });
    }
    const collectedAt = new Date("2026-12-01T10:00:00Z");
    expect(await read(full)).toMatchObject({ status: "collected", collected_minor: 50_000, collected_at: collectedAt });
    expect(await read(behind)).toMatchObject({ status: "partially_collected", collected_minor: 10_000 });
    expect(await read(failed)).toMatchObject({ status: "failed", collected_minor: 50_000 });
    expect(await read(untouched)).toMatchObject({ status: "pending", collected_minor: 0 });
    expect(await read(prepaid)).toMatchObject({ status: "collected", collected_minor: 0, collected_at: collectedAt });

    const audit = await db!.query<{ object_id: string }>("select * from audit_log where action = 'payment.collection_corrected'");
    const corrected = await Promise.all([short, feeOnly, dollars, noEvidence, nothingDue].map(async (id) => (await read(id)).id as string));
    expect(audit.rows.map((r) => r.object_id).sort()).toEqual(corrected.sort());
    const shortId = (await read(short)).id;
    expect(audit.rows.find((r) => r.object_id === shortId)).toMatchObject({
      organization_id: org, actor_type: "system", object_type: "payment",
      before: { status: "collected", amountMinor: 50_000, collectedAt: expect.any(String) }, after: { collectedMinor: 30_000 },
    });
  });

  it("then no file can be saved twice in one business", async () => {
    const save = (organization: string) =>
      db!.query("insert into settlement_files (organization_id, file_hash, carrier, line_count) values ($1, 'once', 'bosta', 0)", [organization]);
    const second = randomUUID();
    await db!.query("insert into organizations (id, slug, name) values ($1, 'mig2', 'Mig 2')", [second]);
    await save(org);
    await save(second);
    await expect(save(org)).rejects.toMatchObject({ code: "23505" });
  });
});
