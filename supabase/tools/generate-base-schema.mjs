// Generates supabase/migrations/20261119000100_operix_base_schema.sql from a
// schema-only pg_dump of ops-hub's Drizzle schema (all migrations applied):
//
//   docker exec <pg> pg_dump -U postgres --schema-only --no-owner --no-privileges -n public postgres > opshub-schema.sql
//   node supabase/tools/generate-base-schema.mjs opshub-schema.sql
//
// Keeps every table, column, index, constraint name and function. Changes:
// tenant_id -> organization_id, tenants -> organizations, drops the old
// app.tenant_id RLS (replaced by the RBAC migration), drops session SETs so
// the file runs on any PostgreSQL, Supabase included.
import fs from "node:fs";
import path from "node:path";

const [input] = process.argv.slice(2);
if (!input) throw new Error("usage: generate-base-schema.mjs <pg_dump schema file>");
let sql = fs.readFileSync(input, "utf8");

// 1. Session settings and schema creation: not portable inside a migration runner.
sql = sql
  .split("\n")
  .filter((line) => !/^SET\s/.test(line))
  .filter((line) => !/^SELECT pg_catalog\.set_config\('search_path'/.test(line))
  .filter((line) => !/^CREATE SCHEMA public;/.test(line))
  .filter((line) => !/^COMMENT ON SCHEMA public/.test(line))
  .filter((line) => !/^\\(un)?restrict /.test(line)) // pg_dump 17 security markers
  .join("\n");

// 2. Old tenant RLS: helper function, policies, enable lines.
sql = sql.replace(
  /CREATE FUNCTION public\.current_tenant_id\(\)[\s\S]*?\$\$;\n/,
  "",
);
sql = sql.replace(/^CREATE POLICY [^\n]*\n/gm, "");
sql = sql.replace(/^ALTER TABLE public\.\w+ (ENABLE|FORCE) ROW LEVEL SECURITY;\n/gm, "");
// Drop pg_dump's per-object comment headers that now point at nothing.
sql = sql.replace(/--\n-- Name: [^\n]*Type: (POLICY|ROW SECURITY);[^\n]*\n--\n\n?/g, "");

// 3. Renames. Constraint and index names are kept: services map them to errors.
sql = sql.replace(/\btenant_id\b/g, "organization_id");
sql = sql.replace(/\bpublic\.tenants\b/g, "public.organizations");
sql = sql.replace(/-- Name: tenants; Type: TABLE/g, "-- Name: organizations; Type: TABLE");

// 4. Collapse the blank-line runs left behind.
sql = sql.replace(/\n{3,}/g, "\n\n");

const header = `-- =============================================================================
-- Operix base schema (portable): ops-hub's tables, generated from its Drizzle
-- migrations 0000-0036 by supabase/tools/generate-base-schema.mjs.
-- Runs on any PostgreSQL 15+ (Supabase included) after the portability shim.
-- Do not edit by hand; change the RBAC migration or add a new migration.
-- =============================================================================

-- Functions come before the tables they read (pg_dump order): validate bodies
-- when they are first called, not at creation. Transaction-local.
set local check_function_bodies = false;
`;
const out = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../migrations/20261119000100_operix_base_schema.sql",
);
fs.writeFileSync(out, header + sql.trim() + "\n");
const tables = (sql.match(/^CREATE TABLE /gm) ?? []).length;
const left = (sql.match(/tenant_id|current_tenant_id|CREATE POLICY/g) ?? []).length;
console.log(`wrote ${path.basename(out)}: ${tables} tables, ${left} leftover tenant references`);
