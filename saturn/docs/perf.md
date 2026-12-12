# Load test (X-02)

Target per `ROADMAP.md` Section 8, X-02: sustain 50 orders/minute and 500
webhooks/minute with a documented p95 latency target, before P1 pilot and
before P3.

## p95 latency targets

| Path                                  | p95 target |
| ------------------------------------- | ---------- |
| `POST /v1/orders`                     | 300 ms     |
| `POST /v1/webhooks/carriers/:carrier` | 100 ms     |

These are the targets this test is measured against, not aspirational
numbers — pick in advance because the order path does a validated write
(customer upsert, address resolve, order create, duplicate-detection scan,
idempotency hash check) while the webhook path is a stateless parse plus an
in-memory dedup check.

## How it was run

A real HTTP load generator (no mocks) drove the live `apps/api` server
(`pnpm start`, port 3001) against the dev Postgres/Redis stack
(`saturn-postgres-1` / `saturn-redis-1`), seeded with the standard demo
tenant (`pnpm db:seed`) plus one API key with full scopes.

Script: see the commit that introduces this doc for the generator (kept in
the session scratch space, not committed, since it's a one-off harness, not
a maintained test). Two independent request streams ran concurrently for
60 seconds:

- `order` stream: one `POST /v1/orders` every 1200 ms (50/min), with a fresh
  `Idempotency-Key` and a distinct phone per request.
- `webhook` stream: one `POST /v1/webhooks/carriers/bosta` every 120 ms
  (500/min), with a fresh `eventId` per request.

Each request's wall-clock latency (`fetch` start to body-read-complete) and
HTTP status were recorded; p50/p95/p99 computed from the sorted sample.

## Finding fixed before the test could run

`POST /v1/webhooks/carriers/:carrier` (`apps/api/src/contexts/fulfillment/shipments/webhook-routes.ts`)
was never registered in `app.ts`/`wiring.ts` — the route 404'd on every real
deployment despite the handler existing. Fixed in the commit right before
this one (`fix(shipments): wire the carrier webhook receiver into the
running app`) by adding a `carriers` map (bosta/posta/jt `HttpCarrierAdapter`
instances) to `wiring.ts` and registering the route whenever shipments and
carriers are both configured. Full suite re-run after the fix: 374/374
passing, lint and typecheck clean.

## Results — 2026-11-12

60-second run, dev machine, local Docker Postgres/Redis, single API process,
no connection pooling tuned beyond defaults.

| Stream   | Count | Errors | p50     | p95     | p99     | Max     | p95 target | Pass |
| -------- | ----- | ------ | ------- | ------- | ------- | ------- | ---------- | ---- |
| orders   | 50    | 0      | 36.1 ms | 47.5 ms | 53.7 ms | 53.7 ms | 300 ms     | ✅   |
| webhooks | 493   | 0      | 4.5 ms  | 6.0 ms  | 7.5 ms  | 12.8 ms | 100 ms     | ✅   |

(493 vs. the nominal 500/min webhook count is the loop's own fixed-interval
scheduling overhead over the 60s window, not dropped/failed requests — every
request issued got a 200.)

Zero errors on both streams. Both p95s land well inside target, on a single
unoptimized dev instance — there is substantial headroom before this becomes
a real bottleneck.

## Caveats

- This is a single-process, single-machine dev-stack result, not a
  production-topology test (no load balancer, no connection pool sizing
  pass, no concurrent-tenant contention).
- The order stream's duplicate-detection check flags most of these requests
  as `DUPLICATE_SUSPECTED` (same SKU set within 24h, by design for the load
  test's repeated payload) — this does not block order creation and is
  reflected in the measured latency, not hidden from it.
- No sustained/soak run (hours) was done — this is a point-in-time check at
  the target rate, matching X-02's "before P1 pilot" scope. A longer soak
  should be run before P3, per the roadmap's own reopened note.


---

# Performance budget and Phase 5 results

Budgets are fixed before measuring. Measure with `scripts/perf/load.mjs`; it exits 1 when a budget is missed, so it can gate a release.

| Path | p95 budget | Source |
| --- | --- | --- |
| `GET /v1/orders` (and status-filtered) | 200 ms | Phase 5 |
| `GET /v1/customers`, `GET /v1/products` | 200 ms | Phase 5 |
| `POST /v1/orders` | 300 ms | X-02 (above) |
| Carrier and Shopify webhooks | 100 ms | X-02 (above) |

## Data volume used

A scratch database (`saturn_perf`, not the dev database) with one tenant: 200,000 orders, 200,000 order lines, 50,000 customers, 50 products, 50 variants. Generated with SQL in the scratch area; not committed.

## Problems found and fixed

1. **Order list sorted every tenant order on each page.** The list orders by `created_at desc, id desc` but no index matched that order. First page: 370 ms (external disk sort). Fix: indexes `orders_tenant_created_idx` and `orders_tenant_status_created_idx` (migration 0035). First page: about 1 ms.
2. **Per-row item count scanned all of `order_lines`.** The subquery filtered on `order_id` only, so the `(tenant_id, order_id)` index was unusable and each of the 50 rows did a sequential scan. Fix: the subquery filters on `tenant_id` too. Measured as part of item 1.
3. **Customer, shipment, stock, return, receipt, ticket, PO, COD, DLQ, webhook and lead lists** all sort by `created_at desc, id desc` with no matching index. Fix: `(tenant_id, created_at desc, id desc)` index on each (migration 0036). Customer list at 50k rows: 4.6 ms, linear in table size without the index.
4. **Segment refresh was an N+1.** Rules that check returns ran one query per customer, and members were inserted one round trip each. Fix: returned-order count computed in the main query; one bulk insert. Covered by `apps/api/tests/segment-refresh.test.ts`.

## Measured results

Load script run against the API on the scratch database, same host, Postgres and Redis in Docker.

| Scenario | Rate | Before (no order indexes) p95 | After p95 | Budget |
| --- | --- | --- | --- | --- |
| list orders | 10/s | 139 ms | 15 ms (run at 20/s) | 200 ms |
| list orders (status) | 20/s | 30 ms | 14 ms | 200 ms |
| list customers | 20/s | - | 18 ms | 200 ms |
| list products | 20/s | - | 13 ms | 200 ms |
| create order | 50/min | - | 41 ms | 300 ms |

"Before" was run at 10/s and "after" at 20/s. p95 values are comparable at these rates.

### 30-minute soak (2026-11-17, 13:04–13:34)

Same scratch data, same host, 1800 seconds at roadmap rates (20/s per list endpoint, 50 order creates/min).

| Scenario | Count | Errors | p50 | p95 | p99 | Budget | Pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| list products | 35,879 | 0 | 5.8 ms | 8.3 ms | 10.2 ms | 200 ms | yes |
| list customers | 35,879 | 0 | 9.7 ms | 11.4 ms | 13.8 ms | 200 ms | yes |
| list orders | 35,879 | 0 | 24.0 ms | 26.0 ms | 29.1 ms | 200 ms | yes |
| list orders (status) | 35,879 | 0 | 24.7 ms | 26.8 ms | 30.2 ms | 200 ms | yes |
| create order | 1,500 | 0 | 24.7 ms | 31.0 ms | 38.2 ms | 300 ms | yes |

No degradation was visible over the run. The list p95 values were stable from start to end.

## Known limits

- These are single-process, single-machine numbers. There is no production topology test.
- `CREATE INDEX` in migrations 0035 and 0036 takes a write lock. On a large production table use `CREATE INDEX CONCURRENTLY`, run outside a transaction, before this migration.
- Web: the entry chunk is 455 KB raw (139 KB gzip). About 125 KB raw of that is page translation dictionaries in both languages, imported eagerly by `apps/web/src/lib/i18n/index.ts`. Moving them behind route loading needs `t()` to become async, so it is not done.
- Shopify product sync sends one HTTP request per variant. It is correct, but a large catalog will be slow. Not measured in this phase.
