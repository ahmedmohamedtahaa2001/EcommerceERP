# System observability and module analytics

**Goal:** every module reports its own analysis, and the system's performance
(requests, errors, latency, backlogs) can be read at one place.

**Non-goals:** external monitoring (Prometheus, Grafana), tracing, alerting
delivery. Those are roadmap X-06 and stay in the backlog.

## Files

- `apps/api/src/observability/request-metrics.ts` — in-memory per-route
  counters and latency samples (count, 4xx, 5xx, p50, p95). Pure class, tested.
- `apps/api/src/observability/module-analytics.ts` — one SQL summary per module
  (orders, inventory, returns, leads, tickets, shipments, exceptions, COD,
  warehouse, outbox and DLQ). Tenant-scoped.
- `apps/api/src/observability/routes.ts` — `GET /v1/system/performance`
  (request metrics + backlogs) and `GET /v1/analytics/modules`.
- `apps/api/src/app.ts` — `onResponse` hook feeding the request metrics.
- `apps/web/src/pages/performance/PerformancePage.tsx` — screen for both.

## Tasks

1. Request metrics class + tests (count, error split, percentile maths).
2. Wire `onResponse` in `app.ts`; expose `GET /v1/system/performance`.
3. Module analytics summaries + `GET /v1/analytics/modules`; integration check
   against the local database.
4. Performance screen and nav entry; openapi registry entries for the new routes.
5. Verify: API suite and typecheck; web tests; live check of both endpoints.

## Honest limits

- Request metrics live in process memory: they reset on restart and cover one
  API instance only. Backlog numbers come from the database and are durable.
- No number is invented: a metric with no data is reported as `null`.

## Status

- Done: request metrics (tested), `GET /v1/system/performance`, `GET /v1/analytics/modules` (verified against the local database), Performance screen (rendered in the browser), OpenAPI entries; full suite 686/686.
- Not done: webhook lag and connector health, durable request history, per-tenant timezone for time windows.

## Update: remaining modules

- Added analysis for customers, products (and SKUs), suppliers and purchase orders, settings and team, audit trail, and integrations (Shopify, Bosta, webhooks). Each is a block in `GET /v1/analytics/modules` and a panel on the Performance screen.
- Verified: the demo tenant's figures match tenant-scoped queries; a database test checks every module block and that an empty tenant reports zeros. Full API suite 686/686 plus the new test; web 97/97.
- Still not covered: outbound order events and the carrier scorecards, which have their own screens.
