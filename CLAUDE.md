# SATURN — guide for coding agents

SATURN is a commerce operating system for Shopify stores in Egypt: orders,
inventory, warehouses, shipping (Bosta), COD and profit, customers, support,
with a two-way Shopify sync. The console is bilingual (EN/AR, RTL).
Everything that ships lives in `saturn/`.

## Context you must know

- **It is live.** The app runs on Railway against the live Supabase database
  and the live store `je-x-store.myshopify.com` (one organization, real orders).
  Pushing to `main` deploys automatically.
- **Shopify (and Bosta) are the source of truth.** The sync reads them and
  never changes the store by itself. Only edits a **signed-in person** makes in
  SATURN are sent to Shopify (see "Two-way sync" below). The write guard
  (`contexts/integration/integrations/shopify/write-guard.ts`) refuses every
  other Shopify write.
- **Architecture: Domain-Driven Design.** The API is split into bounded
  contexts under `apps/api/src/contexts/`; `context-map.ts` says which context
  may use which, and a test enforces it. Read `saturn/docs/architecture/ddd.md`
  before adding a module or a dependency between contexts.
- **Version:** shown under the logo, `apps/web/src/layout/SaturnVersion.tsx`
  (now `v2.3`). Bump it when the user asks for a new version.
- **The user** is the owner/operator. They write in English or Arabic. Explain
  in plain words; say what was checked and what was not.

## Features (one line each; full list in `saturn/docs/product/FEATURES.md`)

- **Orders:** import from Shopify (webhook + history sync, newest first),
  Shopify's order number and placed time shown, automatic checks (address,
  phone, stock), COD confirmation, holds/exceptions, duplicates, quotations,
  status lifecycle (`packages/domain/src/order-state-machine.ts`), edit address
  and items (sent to Shopify).
- **Catalog:** products/variants/images/prices synced both ways, costs, CSV
  import, sales per product. Orders naming an unknown SKU create an archived
  placeholder tagged `shopify-order-only`, merged when the real product arrives.
- **Stock & warehouses:** multi-location (Shopify locations are `SHOPIFY-<id>`),
  reservations, transfers, adjustments, counts, receiving, bins/putaway,
  movements ledger.
- **Fulfilment & delivery:** pick/pack, to-ship list, Bosta shipments and
  tracking, failed deliveries, returns and exchanges, delivery analytics.
- **Manufacturing (phase 1 of 6, plan in `saturn/docs/plans/2026-12-14-manufacturing.md`):**
  work centers, operations, materials, versioned BOMs and routings (parallel
  steps), demand (to order/to stock) and planning board, manufacturing orders
  with frozen BOM/routing, shop-floor runs (good/rework/scrap/hold, never more
  than reached a step). Phase 2a: materials are inventory items (product kind
  `material`, SKU `MAT-…`, never linked or sent to Shopify, refused at
  `SHOPIFY-` locations by DB triggers), fabric rolls, issue/return to orders
  through the stock ledger (`StockService.recordInTransaction`). Phase 2b:
  cutting (markers, lays, roll use with end bits and remnant child rolls,
  bundles of one shade, printable Code 128 tickets in `apps/web/src/lib/barcode`).
  Phase 3: bundles move through the steps (scan screen; each bundle record is
  one run on the job via `ProductionService.recordRunWith`, rework/held pieces
  split into child bundles settled via `settleWith`), WIP board, order hold/resume.
  Phase 3b (`workforce/`): lines, workers (badge codes, no login needed) and skills,
  shifts, daily line targets, downtime, handover notes; runs name their workers
  (`mfg_run_workers`, a team shares good pieces via `splitOutput`).
- **Money:** profit per order/product/governorate, COD with the courier,
  settlements, business costs.
- **People & service:** customers (profiles, lifecycle, segments), leads and
  routing, support desk/tickets, the Inbox (customers' WhatsApp conversations,
  `support/conversations/`, `docs/architecture/inbox.md`), notifications, morning digest.
- **Platform:** RBAC roles per organization, audit trail, API keys, MCP server
  for agents (`apps/mcp`), n8n automations, platform super admin.

## Two-way sync (read before touching anything Shopify)

Shopify code lives in `apps/api/src/contexts/integration/integrations/shopify/`
(file names below are in that folder unless they start with `contexts/`).
One engine, `contexts/integration/sync/sync-service.ts`, runs steps in this order:
**edits → products → costs → orders → customers → order-status → stock →
deliveries** (floating button, hourly, ~20 s after changes).

| Data | Shopify → SATURN | SATURN → Shopify |
| --- | --- | --- |
| Products, variants | `product-sync.ts` pull (incremental, full daily) | queued first (`noteEdit`), then sent at once (`pushOrQueue`); only differences, by id (`product-save.ts`) |
| Stock | `stock-sync.ts` (read-only store: SATURN mirrors Shopify) | every person's on-hand change at a Shopify location, except `ORDER_SHIPPED` |
| Orders: new, date, money, status | `order-backfill.ts`, `order-sync.ts` | status (cancel, fulfil, delivered) |
| Orders: address, items | `ShopifyService.refreshImported` (`service.ts`) | `order-edits.ts` (`orderUpdate`, `orderEdit*`); people edit via `contexts/sales/orders/edit-service.ts` |
| Customers, costs | `customer-sync.ts`, `cost-sync.ts` | same files, `pushOne` |

- A person's edit is queued in `shopify_pending_writes` by DB triggers
  (migrations `20261210000500`, `20261212000200`) and sent by
  `pending-writes.ts` inside `asPersonEdit`. Background work has no session
  user (`app_session_user()` is null), so it never queues anything.
- The pull never overwrites an edit still waiting in the queue.
- Optional **instant updates**: the super admin can subscribe the store's
  change webhooks (products, stock, orders, customers) to
  `POST /v1/webhooks/shopify/:tenantId/changes`; each one asks the
  scheduler for a *targeted* sync soon: only the steps its topic touches
  (`syncAreasForTopic` in `sync-service.ts`), after people's edits. A
  `products/delete` archives that product at once if Shopify confirms it is
  gone. Off by default; the hourly full sync stays the main path (the schedule
  counts only full runs). Each run's Shopify call count is in its audit entry.
- **App uninstall** (`app/uninstalled` → `POST /v1/webhooks/shopify/:tenantId/app`,
  `app-lifecycle.ts`): the link goes inactive, cached/legacy tokens are
  cleared, waiting edits become `failed`; no business data is touched. Late
  copies (triggered before `linked_at`) and duplicates change nothing.
  Reinstall = the super admin re-saves the link (Shopify verifies first).
  Details: `saturn/docs/architecture/shopify-app-lifecycle.md`.
- Order items change in SATURN only while `pending`/`on_hold` with no active
  reservation; later Shopify item changes become an order note instead.
- The Shopify Admin API version (`2026-07`) and its end date live in one file,
  `admin-api.ts`; the Health page warns 60 days before the end. Meta's version is in
  `contexts/integration/connections/meta-api.ts`.
- What a sync could not bring over is written per record (`sync/item-problems.ts`) and shown
  on Health; a list from Shopify is read to its end (`read-all.ts`) or nothing is taken.

## Folder structure

```
ERP/                         repo root: plumbing only
  CLAUDE.md  README.md       this guide; the full product guide (650 lines)
  render.yaml  .github/  .husky/   deploy blueprint, CI (saturn-ci.yml), pre-commit hook
  genz-portal/ Skills/ utils/      NOT part of SATURN (untracked side folders); ignore
saturn/
  apps/api/src               Fastify API, Domain-Driven Design (docs/architecture/ddd.md)
    app.ts  wiring.ts  server.ts  operations/   composition root: routes, object graph, start
    contexts/                bounded contexts, one folder per module inside each
      context-map.ts         which modules each context owns and whom it may use (enforced)
      sales/                 orders, confirmations, quotes, channels, cart-recovery, risk, routing
      catalog/               catalog, availability, bulk
      inventory/             inventory, stock, warehouse, receiving, putaway, purchase-orders, suppliers, reorder
      fulfillment/           fulfillment, shipments, tracking, returns, delivery-analytics
      finance/               finance, accounting, cod, payments, settlements, reconciliation
      customers/             customers, crm, customer-insights, segments, leads
      support/               support, tickets, inbox, work-locks
      analytics/             dashboard, kpis, reports, report-library, scorecards, digest, exports
      automation/            flows (builder, runs, offers, tag rules; shared definition in packages/contracts/src/flows.ts), automations, recipes, playbooks, approvals, notifications
      manufacturing/         engineering (setup, BOMs, routings), planning (demand), production (MOs, jobs, runs), materials (rolls, issues), cutting (markers, lays, bundles), floor (bundles through steps), workforce (lines, people, shifts, downtime)
      integration/           integrations/{shopify,bosta,connectors}, connections, webhooks, sync
      platform/              shared kernel: auth, users, api-keys, audit, company, settings, platform,
                             platform-admin, meta, sandbox, observability, dlq, client-errors, geo
    infrastructure/          supabase/ (withOrg, pool, migrate.ts), events, realtime, jobs, net
  apps/api/tests             vitest; *.integration.test.ts need RUN_DB_TESTS=1;
                             helpers/module-id.ts names files independent of their context
  apps/web/src               React + Vite console
    pages/<area>/            one folder per screen, each with its own i18n.ts (ar + en)
    components/ui/           design system (Button, Modal, Input, Table…)
    lib/api/                 typed API calls; lib/format, lib/i18n
    layout/SaturnVersion.tsx the version shown under the logo
  apps/mcp                   MCP server exposing the API to AI agents
  packages/contracts         published language: Zod schemas + openapi.ts (every route listed)
  packages/domain            pure domain model: governorates (geo.ts), order state machine, RBAC
  packages/shared            shared kernel types: money, phone, errors, clock, i18n helpers
  packages/events, integrations   event dispatcher; carrier interfaces
  packages/db                legacy Drizzle files, kept on purpose (LEGACY_DB_TESTS=1)
  supabase/migrations        the one database schema, plain SQL, applied in name order
  automations/n8n            importable n8n workflows
  docs/                      see "What to read, and when"
  fixtures/ scripts/         webhook/courier fixtures; perf, screenshots, demo store
  start.sh  RUNNING.md       local stack and how to run it
```

### Inside a module (DDD layers by file name)

| Layer | Files | Rule |
| --- | --- | --- |
| Interface | `routes.ts`, `*-routes.ts` | parse input, check permission, call a service, `recordAudit` |
| Application | `service.ts`, `*-service.ts` | use cases and transactions; depends on store interfaces (ports) |
| Domain | `types.ts`, `errors.ts`, pure helpers, `packages/domain` | business rules, no database or HTTP; unit-tested |
| Infrastructure | `pg-*.ts`, `*-store.ts`, external API clients | implements the ports; queries through `withOrg` |

## What to read, and when

| When you are… | Read |
| --- | --- |
| New to the project | root `README.md` (§2 what it does, §6 sync, §12 layout), then `saturn/docs/product/FEATURES.md` |
| Adding a module, moving code, or importing across contexts | `saturn/docs/architecture/ddd.md`, `apps/api/src/contexts/context-map.ts` |
| Running it locally | `saturn/RUNNING.md` |
| Changing anything Shopify | the section above, `saturn/docs/architecture/sync-reliability.md`, `saturn/docs/shopify-connection.md`, `write-guard.ts`, `contexts/integration/sync/sync-service.ts` |
| Writing a migration or SQL | `saturn/docs/database.md`, `saturn/docs/architecture/rbac-schema.md` |
| Following data between modules | `saturn/docs/architecture/data-flow.md` |
| Touching events, automation, or letting a module react to another | `saturn/docs/architecture/events-and-automation.md` |
| Deploying or touching hosting | `saturn/docs/hosting.md`, `render.yaml` |
| Adding an API route or scope | `packages/contracts/src/openapi.ts`, `saturn/docs/api/scopes.md` |
| Working on the MCP server | `saturn/docs/agents/claude.md` |
| Building UI | an existing page in `apps/web/src/pages/` and `components/ui/` |
| Planning or prioritising | `saturn/docs/product/ROADMAP.md`, `saturn/docs/plans/` |
| Checking what the owner still owes (keys, scopes, decisions) | `saturn/docs/product/NEEDS_FROM_YOU.md` (add to it when you need something) |
| Seeing what changed recently | `saturn/docs/product/CHANGELOG.md` (add an entry for each change you ship) |
| Explaining a feature to users | `saturn/docs/product/USER_GUIDE.md` |
| Past audits and competitor notes | `saturn/docs/research/` (background only) |

## Commands (run in `saturn/`)

| Command | What |
| --- | --- |
| `./start.sh` | Local stack (Postgres, Redis, Mailpit in Docker) + API + web |
| `pnpm lint` / `pnpm typecheck` | Must pass; the pre-commit hook runs both |
| `pnpm test` | Unit tests (vitest) |
| `RUN_DB_TESTS=1 pnpm test` | Also DB integration tests, against a **local/CI** database only (needs Docker) |
| `pnpm db:migrate:operix` | Apply `supabase/migrations` to `DATABASE_URL` |

## Rules

- **DDD boundaries:** business code goes in the right context under
  `apps/api/src/contexts/<context>/<module>/`; technical code in
  `infrastructure/`; wiring only in `app.ts`/`wiring.ts`. A new import from
  one context into another must be added to `context-map.ts` on purpose
  (prefer the other context's service or an event; never its `pg-store.ts`).
  `tests/context-map.test.ts` fails otherwise. `packages/domain` and
  `packages/shared` stay pure (ESLint blocks DB, HTTP, Node and app imports).
  New modules follow the layer naming above.
- **Database:** add a new migration file (`YYYYMMDDHHMMSS_name.sql`); never edit
  an applied one. Migrations `0000`/`0100` must keep their original "ops-hub"
  comment (the runner checks hashes). RLS policies use the once-per-statement
  array form (`organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])`).
- **Tenancy:** request code runs queries through `withOrg(pool, orgId, …)`
  (`infrastructure/supabase/with-org.ts`) so RLS
  applies. `runAsServer` is only for platform-admin and background work.
- **Audit:** every mutating route calls `recordAudit(` (enforced by
  `apps/api/tests/audit-coverage.test.ts`; its known-gap lists name files by
  their path inside the module, e.g. `orders/routes.ts`).
- **Contracts:** every route is listed in `packages/contracts/src/openapi.ts`.
- **Shopify link:** only the platform super admin creates, changes or disconnects a
  store link (`/v1/platform/*`); never add a member-side way to edit it.
- **Sync:** new Shopify data flows are a step in `contexts/integration/sync/sync-service.ts`.
  A new SATURN → Shopify edit goes through the `shopify_pending_writes` queue and
  `asPersonEdit`, never a direct write from background code. Keep echo prevention
  and merge rules as pure functions with unit tests. Check new Shopify GraphQL
  with the `shopify-plugin:shopify` skill (validate against the version in `admin-api.ts`).
- **i18n:** every UI string goes in the page's `i18n.ts`, in both `ar` and `en`
  (a test fails on Latin-only Arabic strings, brand names aside).
- **Live system:** never run tests or unscoped writes against the live database.
  Migrate live *before* pushing schema-dependent code to `main` (deploys
  automatically). Ask before migrating live, pushing, or anything that writes to
  the store.
- **Secrets** stay in git-ignored `.env*` files; only `*.example` files are tracked.
