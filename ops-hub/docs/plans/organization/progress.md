# Progress Log: Ops Hub organization

## 2026-11-17

- Read CLAUDE.md, FEATURES.md, ROADMAP.md (sections 0 to 19 indexed by grep)
- Read superpowers and planning-with-files skill folders
- Baseline run:
  - `pnpm -s typecheck` exit 0
  - `pnpm -s lint` exit 1 (29 errors, 4 files)
  - `pnpm -s test` exit 1 (502 passed, 198 skipped, 2 failed tests, 1 suite needs Postgres)
- Created task_plan.md, findings.md, progress.md in `ops-hub/docs/plans/organization/`
- Status: awaiting go-ahead for Phase 2 (green baseline) and Phase 4 (domain regroup, which renames folders)

## 2026-11-17 Phase 2 (green baseline)

- ApiKeysPage: lint errors were hiding broken behaviour. "New key" created a random-named key with no form and never showed the secret; "Revoke" only refetched and never called the API; "Rotate" linked to a route that does not exist. Rewritten to use the existing create modal, the one-time secret reveal, and a confirmed revoke via `DELETE /v1/api-keys/:id`. Rotate removed because the API has no rotate endpoint.
- Shopify outbound: replaced `any` with typed GraphQL responses. Fixed a real bug: `pushInventory` checked `response.userErrors`, but the mutation's errors live under `inventoryUpdateQuantities`, so Shopify inventory errors were silently ignored.
- Shopify routes: `POST /v1/integrations/shopify/products/:id/push` now records an audit entry (success and not-connected).
- OpenAPI: added `POST /orders/backfill`, `POST /product-sync`, `POST /products/:id/push`, `GET /product-syncs`, and `GET /v1/integrations/bosta/deliveries`.
- Docker: `docker compose up -d` (postgres, redis, mailpit running).

Verification output:
- `pnpm lint` exit 0
- `pnpm typecheck` exit 0
- `pnpm test` exit 0: 76 files passed, 30 skipped; 505 tests passed, 197 skipped
- `pnpm test:db` exit 0: 106 files passed; 702 tests passed

Not verified: the ApiKeysPage changes were not exercised in a browser. Next step is a Playwright check of create, reveal, and revoke.

## 2026-11-17 Phase 3 (data-flow model)

- Measured live DB (`ops_hub`): 78 tables; 77 with RLS; `users` lacks RLS and tenant_id.
- Measured source: 94 POST routes, 1 module referencing idempotency keys (orders); 2 outbox call sites; 27 route modules with mutations and no outbox events.
- Found the audit test only scanned files named `routes.ts`, so `orders/exception-routes.ts`, `stock/*-routes.ts`, and the webhook files were unchecked. Extended.
- Found the carrier webhook (`shipments/webhook-routes.ts`) writes without an audit entry. Recorded as a known gap.
- Added `apps/api/tests/data-flow-invariants.test.ts` (6 tests). Audit rule is hard; outbox and idempotency are ratchets.
- Wrote `docs/architecture/data-flow.md`.
- Verification: data-flow + audit tests pass (7 of 7); `pnpm lint` exit 0; `pnpm typecheck` exit 0.

## 2026-11-17 Phase 4 (domain regroup)

Approved by user. Executed by generating domain route files from the working-tree phase files (preserves uncommitted changes), then fixing imports with tsc and lint.

- Moved 70 routes into 17 domain route files (`receiving`, `inventory/cycle-count-routes`, `cod`, `risk`, `returns`, `settlements`, `reconciliation`, `dlq`, `routing`, `purchase-orders`, `scorecards`, `inbox`, `crm`, `automations`, `kpis`, `playbooks`, `sandbox`). Verified every URL from committed phase files is still present (0 missing).
- Split `phase2/extra-services.ts` into `risk/gate-service.ts`, `returns/exchange-service.ts`, `reconciliation/reconciler-service.ts`, `inventory/cycle-count-generator.ts`.
- Added `auth/route-helpers.ts` (routeActor, routeTenantId) and `operations/register.ts` (composition).
- `app.ts`: three phase option blocks replaced by one `operations` block. `wiring.ts`: three phase objects merged into one `operations` object.
- Renamed `phase2.test.ts` -> `cod-risk-settlement-routing.test.ts`, `phase3.test.ts` -> `tickets-reorder-landed-cost.test.ts`. Updated `sandbox-gate.test.ts` import.
- Ratchet baselines in `data-flow-invariants.test.ts` rebuilt from the new module list (outbox 39 modules, idempotency 36 modules).
- Deleted `phase2/`, `phase3/`, `phase4/` folders.

Verification:
- `pnpm typecheck` exit 0; `pnpm lint` exit 0
- `pnpm test` exit 0: 77 files passed; 511 tests passed, 197 skipped
- `pnpm test:db` exit 0: 107 files passed; 708 tests passed

Note: the generation script first failed on missing type imports and some unused destructured deps; both were fixed by hand-checked edits (tsc and lint are clean).

Open: `packages/db/src/schema/phase2.ts` and `phase3.ts` keep phase names. FEATURES.md not updated. Nothing committed.
