import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { REPORTS } from "../src/contexts/analytics/report-library/catalogue";
import { ReportLibraryService } from "../src/contexts/analytics/report-library/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/** Every library report runs, and exports open as Excel / CSV with localized headers. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a1b01";

describe.skipIf(!runDbTests)("report library", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const library = new ReportLibraryService(pool);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'rl-test', 'RL')", [ORG]);
    const cu = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, '+201000000001', '=HYPERLINK(\"x\")') returning id", [ORG])).rows[0]!.id;
    for (const status of ["delivered", "returned_to_sender", "cancelled", "returned_to_sender"]) {
      await client.query(
        `insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor)
         values ($1, 'RL-' || substr(md5(random()::text), 1, 6), $2, $3, 1000, 1000)`, [ORG, cu, status]);
    }
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it.each(REPORTS.map((r) => [r.id]))("%s runs", async (id) => {
    const result = await library.run(ORG, id, undefined, undefined);
    expect(Array.isArray(result.rows)).toBe(true);
    for (const row of result.rows) expect(Object.keys(row)).toEqual(result.columns.map((c) => c.key));
  });

  it("finds the customer who refused twice and cancelled once", async () => {
    const result = await library.run(ORG, "repeat-refusers", undefined, undefined);
    expect(result.rows[0]).toMatchObject({ refused: 2, cancelled: 1, delivered: 1 });
  });

  it("exports Excel with Arabic headers, money in pounds, formulas kept as text", async () => {
    const def = library.definition("best-customers");
    const result = await library.run(ORG, "best-customers", undefined, undefined);
    const book = XLSX.read(library.export(result, def, "xlsx", "ar"), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!, { header: 1 });
    expect(rows[0]).toEqual(def.columns.map((c) => c.label.ar));
    expect(rows[1]).toContain(10); // 1000 piastres → 10 EGP
    const cell = book.Sheets[book.SheetNames[0]!]!["A2"];
    expect(cell.f).toBeUndefined();
    const csv = library.export(result, def, "csv", "en").toString("utf8");
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("'\"=HYPERLINK");
  });

  it("rejects periods longer than a year", async () => {
    await expect(library.run(ORG, "daily-orders", "2024-01-01", "2026-01-01")).rejects.toThrow(/one year/);
  });

  it("true ROAS counts delivered orders only", async () => {
    const month = new Date().toISOString().slice(0, 7);
    await client.query(
      "insert into business_costs (organization_id, period_month, category, amount_minor) values ($1, $2::date, 'ads', 1000)",
      [ORG, `${month}-01`]);
    const r = await library.run(ORG, "true-roas", `${month}-01`, new Date().toISOString().slice(0, 10));
    const row = r.rows.find((x) => x.month === month)!;
    // Fixture: 4 orders of 10 EGP — 3 not cancelled (placed 3000), 1 delivered (1000).
    expect(row).toMatchObject({ ad_spend: 1000, placed_value: 3000, delivered_value: 1000, roas_placed: 3, roas_delivered: 1 });
  });
});
