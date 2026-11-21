/**
 * Applies the Operix schema (`supabase/migrations/*.sql`, in file-name order)
 * to any PostgreSQL 15+ database: Supabase, a managed Postgres, or a local
 * container.
 *
 *   DATABASE_URL=postgres://... pnpm db:migrate:operix
 *
 * Each file runs in its own transaction and is recorded in
 * `operix_meta.applied_migrations`, so re-running only applies new files. A
 * file whose content changed after it was applied stops the run: write a new
 * migration instead of editing an applied one.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import pg from "pg";

const MIGRATIONS_DIR = resolve(
  new URL(".", import.meta.url).pathname,
  "../../../../../supabase/migrations",
);

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function migrate(
  client: pg.ClientBase,
  dir: string = MIGRATIONS_DIR,
  log: (line: string) => void = () => undefined,
): Promise<MigrationResult> {
  await client.query("create schema if not exists operix_meta");
  await client.query(`create table if not exists operix_meta.applied_migrations (
      name text primary key,
      sha256 text not null,
      applied_at timestamptz not null default now())`);

  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const { rows } = await client.query<{ name: string; sha256: string }>(
    "select name, sha256 from operix_meta.applied_migrations",
  );
  const done = new Map(rows.map((r) => [r.name, r.sha256]));
  const result: MigrationResult = { applied: [], skipped: [] };

  for (const name of files) {
    const sql = readFileSync(join(dir, name), "utf8");
    const sha = createHash("sha256").update(sql).digest("hex");
    const previous = done.get(name);
    if (previous !== undefined) {
      if (previous !== sha) {
        throw new Error(
          `${name} changed after it was applied; add a new migration instead`,
        );
      }
      result.skipped.push(name);
      continue;
    }
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query(
        "insert into operix_meta.applied_migrations (name, sha256) values ($1, $2)",
        [name, sha],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw new Error(`${name} failed: ${(error as Error).message}`);
    }
    result.applied.push(name);
    log(`applied ${name}`);
  }
  return result;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }
  const ssl = process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: false } : undefined;
  const client = new pg.Client({ connectionString: url, ...(ssl ? { ssl } : {}) });
  await client.connect();
  try {
    const { applied, skipped } = await migrate(client, MIGRATIONS_DIR, console.log);
    console.log(`done: ${applied.length} applied, ${skipped.length} already applied`);
  } finally {
    await client.end();
  }
}
