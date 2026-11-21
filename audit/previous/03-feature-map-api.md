# Feature Map: API and DB (ops-hub)

Scope: `ops-hub/apps/api/src`, `ops-hub/apps/api/tests`, `ops-hub/packages/db/src/schema`, `ops-hub/packages/db/migrations`.

Method:
- Routes: `grep -rnE "app\.(get|post|put|patch|delete)\("` plus multi-line `app.<verb>(` followed by a path string. About 186 route registrations across 37 route files.
- Orphans: for every `.ts` file under `apps/api/src`, grep for an import whose path ends in `<dir>/<name>` or `./<name>` across `apps/api/src`, `apps/api/tests`, `packages/db/src`, and `scripts`. Files with no match were checked by hand.
- Migrations: 33 entries in `packages/db/migrations/meta/_journal.json` (0000 to 0032).

Roles: **Entry** = routes/webhooks. **Logic** = service. **Data** = pg-store / store / schema. **Tests** = files under `apps/api/tests` that import the module. **Config** = wiring or env. **Docs** = README or docs folder.

Note on docs: no per-feature docs were found under `apps/api/src`. The only docs are `ops-hub/README.md` and `ops-hub/docs/`. Per-feature doc coverage was not audited in depth.

## Feature areas

### Auth and access
- Entry: `auth/routes.ts` (login, logout, me), `auth/http.ts`
- Logic: `auth/service.ts`, `auth/request-authenticator.ts`, `auth/context.ts` (`requirePermission`, `requirePrincipal`)
- Data: `auth/pg-directory.ts`, `auth/redis-session-store.ts`, `auth/redis-rate-limiter.ts`
- Support: `auth/passwords.ts`, `auth/types.ts`, `auth/errors.ts`
- Schema: `packages/db/src/schema/core.ts` (users, memberships, tenants)
- Tests: `auth.test.ts`, `auth.integration.test.ts`, `auth-membership.test.ts`, `passwords.test.ts`, `rbac.test.ts`
- Config: `wiring.ts` (Redis, rate limiter)

### Catalog (products, variants, import)
- Entry: `catalog/routes.ts` (9 routes)
- Logic: `catalog/service.ts`, `catalog/import-service.ts`, `catalog/import-parse.ts`
- Data: `catalog/pg-store.ts`, `catalog/types.ts`, `catalog/errors.ts`
- Schema: `packages/db/src/schema/catalog.ts`
- Tests: `catalog.test.ts`, `catalog.integration.test.ts`, `catalog-import.integration.test.ts`, `catalog-import-parse.test.ts`, `catalog-attributes.test.ts`, `catalog-attributes.integration.test.ts`

### Inventory, locations, bins
- Entry: `inventory/routes.ts` (8 routes)
- Logic: `inventory/service.ts`, `inventory/utilization.ts`
- Data: `inventory/pg-store.ts`, `inventory/types.ts`, `inventory/errors.ts`
- Schema: `packages/db/src/schema/inventory.ts`, `warehouse.ts`
- Tests: `inventory.integration.test.ts`, `location-capacity.integration.test.ts`, `location-utilization.test.ts`

### Stock ledger, adjustments, reservations
- Entry: `stock/routes.ts` (4), `stock/reservation-routes.ts` (2), `stock/adjustment-routes.ts` (1)
- Logic: `stock/service.ts`, `stock/reservation-service.ts`, `stock/adjustment-service.ts`
- Data: `stock/pg-store.ts`, `stock/pg-reservation-store.ts`
- Support: `stock/redis-lock.ts`, `stock/adjustment-reasons.ts`, `stock/reservation-types.ts`, `stock/reservation-errors.ts`, `stock/types.ts`, `stock/errors.ts`
- Schema: `packages/db/src/schema/inventory.ts`
- Tests: `stock.integration.test.ts`, `reservation.integration.test.ts`, `adjustment.test.ts`, `stock-transfer.integration.test.ts`, `availability.test.ts`, `availability.integration.test.ts`

### Availability
- Entry: `availability/routes.ts` (1)
- Logic: `availability/service.ts`, `availability/pg-tenant-policy.ts`
- Support: `availability/types.ts`, `availability/errors.ts`
- Tests: `availability.test.ts`, `availability.integration.test.ts`

### Warehouse and putaway
- Entry: `warehouse/routes.ts` (5), `putaway/routes.ts` (2)
- Logic: `warehouse/service.ts`, `warehouse/rules.ts`, `putaway/service.ts`
- Support: `putaway/errors.ts`
- Schema: `packages/db/src/schema/warehouse.ts`
- Tests: `warehouse-rules.test.ts`, `putaway.integration.test.ts`
- Note: `phase2/routes.ts` also exposes `/v1/putaway/suggestion`.

### Orders (intake, lifecycle, exceptions, duplicates)
- Entry: `orders/routes.ts` (8), `orders/exception-routes.ts` (4)
- Logic: `orders/service.ts`, `orders/lifecycle-service.ts`, `orders/validation-service.ts`, `orders/duplicate-detection-service.ts`, `orders/exception-service.ts`, `orders/exception-sla.ts`
- Data: `orders/pg-store.ts`, `orders/pg-order-event-store.ts`, `orders/pg-exception-store.ts`
- Support: `orders/order-number.ts`, `orders/idempotency-hash.ts`, `orders/types.ts`, `orders/errors.ts`, `orders/duplicate-errors.ts`
- Schema: `packages/db/src/schema/orders.ts`, `order-events.ts`, `exceptions.ts`
- Tests: `orders.integration.test.ts`, `order-lifecycle.integration.test.ts`, `order-validation.integration.test.ts`, `order-duplicate-detection.integration.test.ts`, `order-number.integration.test.ts`, `idempotency-hash.test.ts`, `exception-service.test.ts`, `exception-store.integration.test.ts`
- Related: `phase2/routes.ts` (`/v1/orders/:id/risk-score`, `/v1/orders/:id/risk-gate`)

### Customers
- Entry: `customers/routes.ts` (4)
- Logic: `customers/service.ts`
- Data: `customers/pg-store.ts`; `customers/types.ts`, `customers/errors.ts`
- Schema: `packages/db/src/schema/orders.ts` (customers table, unverified which file defines it)
- Tests: `customers.test.ts`, `customers.integration.test.ts`
- Related: `phase3/routes.ts` (`/v1/customers/:id/profile`, `/v1/consents`)

### Shipments and carriers
- Entry: `shipments/routes.ts` (5), `shipments/webhook-routes.ts` (1, carrier webhook)
- Logic: `shipments/service.ts`, `shipments/normalize.ts`, `shipments/webhook-signature.ts`
- Data: `shipments/pg-store.ts`; `shipments/types.ts`
- Orphan: `shipments/scan-gap.ts`
- Schema: `packages/db/src/schema/shipments.ts`
- Tests: `shipment-lifecycle.test.ts`, `carrier-webhook-signature.test.ts`
- Carrier adapters: `integrations/http-carrier-adapter.ts` (shared base, used by `wiring.ts`), `integrations/bosta/adapter.ts`

### Bosta integration
- Entry: `integrations/bosta/routes.ts` (6, including `/v1/webhooks/bosta/:tenantId`)
- Logic: `integrations/bosta/service.ts`, `integrations/bosta/adapter.ts`, `integrations/bosta/status.ts`
- Data: `integrations/bosta/client.ts`
- Schema: `packages/db/src/schema/bosta.ts`
- Tests: `bosta-adapter.test.ts`, `bosta.integration.test.ts`
- Config: `BOSTA_*` env vars (see gaps file)

### Shopify integration
- Entry: `integrations/shopify/routes.ts` (7, including `/v1/webhooks/shopify/:tenantId/orders`)
- Logic: `integrations/shopify/service.ts`, `integrations/shopify/inbound.ts`, `integrations/shopify/admin-auth.ts`
- Token: `integrations/shopify/admin-token.ts` (`AdminTokenManager`, referenced only by tests)
- Orphan: `integrations/shopify/outbound.ts` (`ShopifyOutbound`, no references)
- Schema: `packages/db/src/schema/shopify.ts`
- Tests: `shopify.integration.test.ts`, `shopify-admin-auth.test.ts`, `shopify-admin-token.test.ts`, `shopify-order-reconcile.test.ts`, `shopify-backfill.test.ts`, `shopify-product-import.test.ts`

### Connectors (generic health)
- Entry: `integrations/connectors/routes.ts` (3)
- Logic: `integrations/connectors/health.ts`
- Tests: none found by name. Only indirect coverage was seen.

### Purchasing and suppliers (phase 3)
- Entry: `phase3/routes.ts` (34 routes: suppliers, reorder suggestions, purchase orders, carrier scorecard, claims, tickets, inbox, macros, consents, segments, automations, KPIs, alerts)
- Logic: `suppliers/service.ts`, `purchase-orders/service.ts`, `reorder/service.ts`, `receiving/service.ts`
- Tests: `phase3.test.ts` (one file), `phase2.test.ts`
- Note: `phase3/` is a route-only folder. Its logic lives in the feature folders above.

### Returns, refunds, COD, cycle counts (phase 2)
- Entry: `phase2/routes.ts` (31 routes: receipts, cycle counts, COD tasks, returns, refunds, exchanges, settlements import, reconciliation, DLQ replay, routing preview). `phase2/extra-services.ts` is a helper.
- Logic: `returns/service.ts`, `payments/cod-service.ts` (orphan), `reconciliation/service.ts`, `dlq/service.ts`, `routing/service.ts`, `settlements/service.ts`
- Tests: `phase2.test.ts`, `returns-policy.test.ts`, `reconciliation`: none by name

### Settlements
- Entry: `phase2/routes.ts:483` (`/v1/settlements/import`)
- Logic: `settlements/service.ts` (live path, parser registry)
- Orphan: `settlements/import.ts` (`parseSettlementCsv`, `reconcileSettlement`), duplicates `service.ts`
- Tests: none found by name

### Leads and CRM
- Entry: `leads/routes.ts` (7)
- Logic: `leads/service.ts`, `crm/service.ts`, `scorecards/service.ts`
- Tests: `leads.test.ts`

### Tickets, inbox, macros
- Entry: `phase3/routes.ts` (tickets, inbox, macros)
- Logic: `tickets/service.ts`, `inbox/service.ts`
- Tests: `phase3.test.ts`

### Automations, segments, notifications
- Entry: `phase3/routes.ts` (automations, starter automations, segments), `notifications/routes.ts` (2)
- Logic: `automations/service.ts`, `automations/starter.ts`, `segments/service.ts`, `notifications/service.ts`, `notifications/templates.ts`
- Tests: `notifications.test.ts`

### Playbooks, safety, sandbox (phase 4)
- Entry: `phase4/routes.ts` (5: morning report, exception triage, settlement analysis, sandbox reset, safety check)
- Logic: `playbooks/service.ts`, `risk/service.ts`
- Sandbox: `platform/service.ts` (`SandboxService.reset`)
- Tests: none. `playbooks`, `phase4`, and `risk` have no test file.

### Audit log
- Entry: `audit/routes.ts` (1)
- Logic: `audit/record.ts`, `audit/pg.ts`, `audit/types.ts`
- Schema: `packages/db/src/schema/audit-log.ts`
- Tests: `audit.test.ts`, `audit.integration.test.ts`, `audit-coverage.test.ts`

### Users and tenant settings
- Entry: `users/routes.ts` (3), `settings/tenant-settings-routes.ts` (2)
- Logic: `users/service.ts`, `settings/service.ts`, `company/service.ts`
- Company profile: `company/routes.ts` (2), `company/validation.ts`
- Tests: `users.integration.test.ts`, `operations-settings.test.ts`, `company.integration.test.ts`, `company-profile.test.ts`

### Bulk changes
- Entry: `bulk/routes.ts` (2)
- Logic: `bulk/service.ts`, `bulk/validation.ts`
- Tests: `bulk.integration.test.ts`, `bulk-validation.test.ts`

### Webhooks (outbound)
- Entry: `webhooks/routes.ts` (5)
- Logic: `webhooks/outbound-service.ts`
- Schema: `packages/db/src/schema/webhook-subscriptions.ts`
- Tests: `outbound-webhooks.integration.test.ts`

### Reporting, KPIs, analytics, exports
- Entry: `reports/routes.ts` (1), `exports/routes.ts` (4), `observability/routes.ts` (2), `delivery-analytics/routes.ts` (1), `geo/routes.ts` (2), `meta/routes.ts` (1), `tracking/routes.ts` (1, public)
- Logic: `reports/service.ts`, `exports/service.ts`, `exports/csv.ts`, `kpis/service.ts`, `delivery-analytics/service.ts`, `delivery-analytics/exception-routing.ts`, `observability/module-analytics.ts`, `observability/request-metrics.ts`
- Tests: `csv.test.ts`, `exports.integration.test.ts`, `kpis.test.ts`, `delivery-analytics.test.ts`, `module-analytics.integration.test.ts`, `request-metrics.test.ts`, `geo.test.ts`, `meta.test.ts`, `tracking`: none by name
- Gap: `accounting/service.ts` has no route and no test. See the orphan list below.

### API keys
- Entry: `api-keys/routes.ts` (3)
- Logic: `api-keys/service.ts`, `api-keys/keys.ts`
- Data: `api-keys/pg-store.ts`; `api-keys/types.ts`, `api-keys/errors.ts`
- Schema: `packages/db/src/schema/api-keys.ts`
- Tests: `api-keys.test.ts`, `api-keys.integration.test.ts`

### Events, queues, workers
- Logic: `events/worker.ts` (`startEventWorker`), `events/pg-boss-queue.ts`, `events/pg-outbox-store.ts`, `events/pg-processed-event-store.ts`
- Schema: `packages/db/src/schema/events.ts`
- Tests: `events.integration.test.ts` (imports `DOMAIN_EVENTS_QUEUE` from `worker.ts`)
- Gap: `startEventWorker` has no caller outside tests. See the gaps file.

### Platform
- `platform/list-contract.ts` (used by many route files), `platform/service.ts` (sandbox reset), `platform/pagination.ts` (orphan)
- Tests: `list-contract.test.ts`, `platform.test.ts`, `request-metrics.test.ts`

### App and boot
- `app.ts` (Fastify app, public endpoints `/healthz`, `/readyz`, `/v1/openapi.json`, `/docs`), `wiring.ts` (dependency injection and env reads), `server.ts` (entry, `pnpm start`), `index.ts`, `bootstrap-owner.ts` (`pnpm bootstrap:owner`), `seed-password.ts`
- Tests: `app.test.ts`, `openapi.test.ts`, `phase4`: none

### Database package (`packages/db`)
- Schema files (`packages/db/src/schema/`): core, inventory, orders, order-events, catalog, shipments, warehouse, bosta, shopify, phase2, phase3, exceptions, leads, api-keys, audit-log, events, webhook-subscriptions, index. Total 2,466 lines.
- Migrations: 0000 to 0032 (SQL plus `meta/*_snapshot.json`). Row-level security is in `0002_rls.sql` (`current_tenant_id()` policies on tenants, memberships, audit_log, and others).
- Runtime helpers: `client.ts`, `tenant.ts` (`withTenant`), `seed.ts`, `reset.ts`, `ping.ts`
- Tests: `packages/db/tests/rls.integration.test.ts` (gated by `RUN_DB_TESTS`)

## Orphan and suspicious files

Checked by grepping for each module's import path (`from ".../<dir>/<name>"` or `./<name>`) across `apps/api/src`, `apps/api/tests`, `packages/db/src`, and `scripts`.

| File | Result | Evidence |
|---|---|---|
| `platform/pagination.ts` | Orphan. Exports `paginate`, `listQuery`, `registerListRoute`. Nothing imports them. | `grep -rn "pagination" apps/api/src` finds no import. `platform/list-contract.ts` is the live contract. |
| `shipments/scan-gap.ts` | Orphan. Exports `findStalledShipments`. | No import or name match in `src` or `tests`. |
| `payments/cod-service.ts` | Orphan. Exports `CodService`. | Nothing imports `payments/`. COD flow goes through `phase2/routes.ts` and its own store. |
| `settlements/import.ts` | Orphan and duplicate. `parseSettlementCsv`, `reconcileSettlement`. | `settlements/service.ts` defines its own `SettlementLine` and parser. |
| `integrations/shopify/outbound.ts` | Orphan. `ShopifyOutbound` class. | No import in `src` or `tests`. |
| `events/worker.ts` | Test-only. `startEventWorker` has no runtime caller. | Only `tests/events.integration.test.ts` imports it. |
| `integrations/shopify/admin-token.ts` | Test-only. `AdminTokenManager` not used by `src`. | Only `tests/shopify-admin-token.test.ts` imports it. |
| `bootstrap-owner.ts`, `seed-password.ts`, `server.ts`, `index.ts` | Entry points, not orphans. | `apps/api/package.json` scripts (`start`, `bootstrap:owner`) and root `package.json` (`db:seed:password`). |

Names like `old`, `backup`, `copy`, `test2`, `.orig`, or `.bak` were searched. None were found under `apps/api` or `packages/db`.

## Feature folders with no test file

No test file references these folders: `accounting/`, `phase4/`, `playbooks/`.

Single-file coverage (one test file): `automations/`, `delivery-analytics/`, `geo/`, `inbox/`, `notifications/`, `phase2/`, `phase3/`, `purchase-orders/`, `putaway/`, `receiving/`, `reconciliation/`, `reorder/`, `risk/`, `scorecards/`, `segments/`, `settlements/`.

## Counts

- Route files: 37 (about 186 route registrations)
- Feature folders under `apps/api/src`: 52 (including `integrations/` subfolders)
- API test files: 73 (including `fakes.ts`)
- Schema files: 18
- Migrations: 33 (0000 to 0032)
- Orphan or test-only modules: 7
