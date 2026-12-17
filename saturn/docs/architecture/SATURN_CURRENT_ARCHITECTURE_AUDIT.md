# SATURN — current architecture audit (2026-12-17)

Scope: how data enters, moves through and leaves SATURN (Shopify, Bosta, the
console), the database behind it, and where it breaks or slows down. Read-only
audit of branch `release/orders-filters-timeline` (HEAD `41ca78a3b6`), followed
by the fixes on `feature/data-architecture`. Every finding names its evidence.
"Verified" means reproduced by a test or read in the code path end to end;
"reported" means found by reading and not reproduced.

## 1. Shape of the system

```mermaid
flowchart LR
  subgraph Providers
    SH[Shopify Admin GraphQL 2026-01]
    SW[Shopify webhooks]
    BO[Bosta API v2]
    BW[Bosta webhook]
  end
  subgraph API["Fastify API (one process, modular monolith)"]
    RT[routes per module] --> SV[services]
    SV --> PG[(Postgres / Supabase, RLS via withOrg)]
    SY[SyncService steps] --> PG
    SC[SyncScheduler hourly + debounce] --> SY
    PW[pending-writes sender] --> SH
    IN[webhook inbox + worker]:::new
  end
  WEB[React console, TanStack Query] -- REST + SSE --> RT
  SW --> IN --> SV
  BW --> IN
  SY -- read --> SH
  SY -- read --> BO
  PG -- triggers queue person edits --> PW
  classDef new fill:#e7f5e9,stroke:#2f7d32;
```

- **One deployable** (Railway): API with in-process timers (sync scheduler,
  Bosta timer, inbox worker), Postgres (Supabase), Redis (sessions, rate limit,
  stock lock). No message broker. This is the right size for one store and a
  handful of users; see §8.
- **Tenancy:** every request query runs in `withOrg` (sets the org and user for
  RLS). Background work runs in `runAsServer` (no session user).
- **Two-way sync:** Shopify/Bosta are the source of truth. Person edits are
  queued by DB triggers into `shopify_pending_writes` (gated by
  `app_session_user()`), sent by `pending-writes.ts` through `asPersonEdit` and
  the write guard. This table is already a transactional outbox.

## 2. Provider matrix (as found)

| Provider | In | Out | Auth | Rate limit handling | Idempotency |
| --- | --- | --- | --- | --- | --- |
| Shopify | pull steps (products, costs, orders, customers, order-status, stock), `orders/create` webhook, optional change webhooks | pending writes (orders, address, lines, stock, customers, costs, products) | client credentials or legacy token, encrypted | **none** (THROTTLED/429 thrown) | imports by Shopify order id; webhook **not** deduplicated |
| Bosta | 10-min timer + sync step, webhook | create deliveries (person action) | API key, webhook secret | 429 retry in client | **none** on create; webhook re-applied |
| Odoo, Meta Ads | — | — | — | — | design only (§ data architecture doc) |

## 3. Findings (prioritised)

| # | Severity | Finding | Evidence | Status |
| --- | --- | --- | --- | --- |
| F1 | High | Manual "Import orders", "Product sync", "Retry import" ran as the signed-in person, so DB triggers queued Shopify's own data back to Shopify (echo). Same for manual "Sync Bosta" (status changes queued as order writes). | `shopify/routes.ts` (backfill, product sync, retry), `bosta/routes.ts` sync; scheduled path uses `runAsServer` in `sync-service.ts` | **Verified** (test `shopify-manual-pull-context.test.ts` fails before the fix); fixed |
| F2 | High | No Shopify throttle handling: ~9 GraphQL helpers throw on `THROTTLED` (HTTP 200) or 429; a busy store fails whole steps. | each `shopify/*.ts` fetch helper | Fixed: `admin-throttle.ts` wraps fetch for Admin GraphQL only |
| F3 | High | Bosta: the 10-min timer and the sync's `deliveries` step held different locks and ran together; a late webhook could move a shipment backwards or reopen a delivered one; a timeout during create could produce a second parcel. | `wiring.ts` Bosta timer, `bosta/service.ts apply()`, `createDeliveries` | Fixed (per-business lock shared, `mayChangeStatus`, create log in `shipment_requests`); verified by DB tests |
| F4 | High | Edits to Shopify vanished silently after 5 failures (no status, no backoff, not shown). | `pending-writes.ts` poll `attempts < 5` | Fixed: status lifecycle + backoff + list/retry API + Health screen |
| F5 | Medium | Webhooks processed inside the HTTP request (Shopify allows 5 s), no `X-Shopify-Webhook-Id` dedup, nothing kept on failure. | `shopify/routes.ts` `/orders`, `bosta/routes.ts` | Fixed: durable inbox (verify → store → 200 → worker) |
| F6 | Medium | One product that always fails held the product watermark, so every pull re-read more of the catalogue. | `product-sync.ts` mark handling | Fixed: mark advances, bounded 6 h re-read window |
| F7 | Medium | Failed order imports were never retried automatically. | `order-backfill.ts` | Fixed: retried hourly, up to 10 times |
| F8 | Medium | Stock merge could count a change twice on writable stores while its stock write was still queued. | `stock-sync.ts` | Fixed: variants with open stock writes skipped, failed ones closed |
| F9 | Medium | Order history import ran before order-status, stock and deliveries, delaying them on a big backlog. | `sync-service.ts` step order | Fixed: `order-history` is the last step |
| F10 | Medium | Console: every live event refetched every query on screen; top bar downloaded the whole open-exceptions list every minute to show a number. | `useLiveUpdates.ts`, `Topbar.tsx` | Fixed: area-scoped refresh; `GET /v1/exceptions/count` |
| F11 | Medium | Search uses `ILIKE '%…%'` with no index that can serve it. | orders/customers/catalog `pg-store.ts` | Fixed: trigram GIN indexes (measured below) |
| F12 | Medium | `fetchAllPages` downloads up to 5,000 rows for Products, Availability, Movements and product pickers; Movements read oldest first, so past 5,000 movements the newest were never shown. | `lib/api/*`, `MovementsPage.tsx` | Fixed in R2 (server paging, newest first) |
| F13 | Low | Scheduler `tick()` could overlap itself. | `scheduler.ts` | Fixed (reentrancy guard) |
| F14 | Medium | Customer pull stored SATURN's version as the baseline on read-only stores, so the next pull overwrote a SATURN edit with Shopify's older details. | `customer-sync.ts` | Fixed in R2 (`baselineAfter`, tested) |
| F15 | Info | Plain-text live credentials in an untracked doc (`docs/shopify-connection.md`). | file | Owner action: rotate and delete the file (NEEDS_FROM_YOU) |
| — | Checked, false | "Missing `shopify_order_imports(org, order_id)` index". | exists in `20261129000200_shopify_two_way.sql` | no action |

## 4. Database observations

- Keyset paging is used for orders and most lists; movements page in
  ascending order (newest-first screens re-sort; roadmap R2).
- RLS is per statement in the array form; `withOrg` everywhere in request code.
- Exceptions count uses `exceptions_tenant_status_idx` (checked with EXPLAIN).
- Search, measured on a local Docker Postgres 16, 200,000 seeded customers,
  `full_name/email/phone ILIKE '%term%' LIMIT 50`:

  | Case | Before (seq scan) | After (trigram GIN) |
  | --- | --- | --- |
  | term found | 54.1 ms | 2.5 ms |
  | term not found | 60.0 ms | 3.8 ms |

  Seed removed afterwards. Not measured on Supabase.

## 5. What was not checked

- Nothing was run against the live database, the live store or live Bosta.
  Throttle behaviour is tested against Shopify's documented response shapes
  (fake fetch), not a real throttled store.
- No load test against production (forbidden by the mission). Local load
  numbers beyond the search measurement were not collected in this session.
