# SATURN — guide for coding agents

SATURN is a commerce operating system for Shopify stores: orders, inventory,
warehouses, shipping (Bosta), COD and profit, customers, support, with a
two-way Shopify sync. Everything that ships lives in `saturn/`.

## Layout

```
saturn/
  apps/api        Fastify API, sync engine, scheduler, workers, integrations
  apps/web        React + Vite console (EN/AR, RTL), TanStack Query
  apps/mcp        MCP server exposing the API to AI agents
  packages/       contracts (Zod + OpenAPI list), domain, events, integrations, shared,
                  db (legacy Drizzle files, kept on purpose; tests gated by LEGACY_DB_TESTS=1)
  supabase/migrations   the one database schema (plain SQL, applied in name order)
  automations/n8n importable n8n workflows
  docs/           database.md, hosting.md, architecture/, product/ (FEATURES, USER_GUIDE,
                  ROADMAP, NEEDS_FROM_YOU), plans/, research/
```

Root holds only repo plumbing: `.github/workflows/saturn-ci.yml`, `.husky/`,
`render.yaml`, this file and `README.md` (the full product guide).

## Commands (run in `saturn/`)

| Command | What |
| --- | --- |
| `./start.sh` | Local stack (Postgres, Redis, Mailpit in Docker) + API + web |
| `pnpm lint` / `pnpm typecheck` | Must pass; the pre-commit hook runs both |
| `pnpm test` | Unit tests (vitest) |
| `RUN_DB_TESTS=1 pnpm test` | Also DB integration tests, against a **local/CI** database only |
| `pnpm db:migrate:operix` | Apply `supabase/migrations` to `DATABASE_URL` |

## Rules

- **Database:** add a new migration file; never edit an applied one. Migrations
  `0000`/`0100` must keep their original "ops-hub" comment (the runner checks hashes).
  RLS policies use the once-per-statement array form
  (`organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])`).
- **Tenancy:** request code runs queries through `withOrg(pool, orgId, …)` so RLS
  applies. `runAsServer` is only for platform-admin and background work.
- **Audit:** every mutating route calls `recordAudit(` (enforced by `apps/api/tests/audit-coverage.test.ts`).
- **Contracts:** every route is listed in `packages/contracts/src/openapi.ts`.
- **Shopify link:** only the platform super admin creates, changes or disconnects a
  store link (`/v1/platform/*`); never add a member-side way to edit it.
- **Sync:** new Shopify data flows are a step in `apps/api/src/sync/sync-service.ts`;
  keep echo prevention and test merge rules as pure functions.
- **i18n:** every UI string goes in the page's `i18n.ts`, in both `ar` and `en`.
- **Live system:** the app runs on Railway against the live Supabase database.
  Never run tests or unscoped writes against it. Migrate live *before* pushing
  schema-dependent code to `main` (deploys automatically).
- **Secrets** stay in git-ignored `.env*` files; only `*.example` files are tracked.
