# SATURN — target data architecture

Decision record for how SATURN takes in, owns, sends and serves data as it
grows from one Shopify store + Bosta to several stores and providers (Odoo,
Meta Ads). Built on what exists; no new infrastructure unless the numbers ask
for it.

## 1. Principles

1. **Modular monolith on Postgres.** One API, bounded contexts
   (`context-map.ts`), one database. No Kafka, no microservices, no separate
   cache tier. Revisit only when a measured limit is hit (§7).
2. **Providers own their data; SATURN owns its own.** Field-level owners are in
   `SATURN_DATA_OWNERSHIP_MATRIX.md`. A pull never overwrites a SATURN-owned
   field or an edit still waiting to go out.
3. **In through the inbox, out through the outbox.** Every provider push
   (webhook) is verified, stored once, acknowledged, then processed. Every
   SATURN → provider change is a row in an outbox table written in the same
   transaction as the change, sent by a worker, retried with backoff, visible
   when it fails.
4. **Pull is the safety net.** Webhooks are hints; the scheduled sync
   reconciles everything (providers do not guarantee delivery or order).
5. **Everything retried is idempotent** (provider ids, delivery ids, create
   request logs).

## 2. Flow

```mermaid
flowchart TB
  W[Provider webhook] --> V{verify signature/secret}
  V -- bad --> R401[401]
  V -- ok --> I[(integration_inbox<br/>unique org+provider+delivery_id)]
  I --> A200[200 at once]
  I --> WK[Inbox worker<br/>FOR UPDATE SKIP LOCKED]
  WK --> H[handler: import / apply / request sync]
  H --> C[(canonical tables)]
  WK -- fails 8x --> D[dead → Health screen → retry]
  S[Scheduler] --> P[Pull steps] --> C
  U[Person edit] --> C
  C -- trigger, same txn --> O[(shopify_pending_writes = outbox)]
  O --> SN[Sender: asPersonEdit + write guard + throttle]
  SN --> SH[Shopify]
  SN -- fails --> F[failed → Health screen → retry]
```

Built in this round: inbox (`integration_inbox`, `contexts/integration/webhook-inbox/`),
outbox lifecycle (`status`, `next_attempt_at`), throttle wrapper, Health screen.

## 3. Provider adapter contract (design)

Each provider is a module under `contexts/integration/integrations/<provider>/`
exposing the same capabilities, so the sync engine and Health screen treat
them alike:

| Capability | Meaning | Shopify | Bosta | Odoo (design) | Meta Ads (design) |
| --- | --- | --- | --- | --- | --- |
| `verifyWebhook(headers, raw)` | authenticity | HMAC-SHA256 of raw body | shared secret in `Authorization` | n/a (polling) | n/a |
| `deliveryId(headers, body)` | dedup key | `X-Shopify-Webhook-Id` | hash(tracking, state, timestamp) | — | — |
| `pull(step, cursor)` | incremental read | GraphQL, `updated_at` cursor | list deliveries by page | JSON-2 `search_read` by `write_date` | async insights report runs |
| `send(outboxRow)` | write | GraphQL mutations | create delivery | JSON-2 `write`/`create` | none (read-only) |
| `rateLimit` | client-side pacing | cost bucket (`throttleStatus`) | 429 retry | server-side; keep calls small | `x-fb-ads-insights-throttle` header, error 4 |
| `health()` | facts for the screen | last run, edits, inbox | last pass, inbox | last pull | last report run |

New providers add a step to `sync-service.ts` and a handler key to the inbox
worker (`provider:topic`); the `integration_inbox.provider` check constraint
gets a new value in a new migration.

## 4. Jobs and priorities

One scheduler, one sync run per business at a time (`tenantSyncLock`). Step
order puts fresh data first: **edits → products → costs → orders (changes) →
customers → order-status → stock → deliveries → order-history**. The inbox
worker and the outbox sender run alongside; the Bosta webhook and Bosta pass
share one per-business lock. If one business's sync ever delays others, run
businesses with a small concurrency limit (2–4) — not needed at one store.

## 5. Caching and freshness

| Data | Served from | Freshness |
| --- | --- | --- |
| Orders, stock, shipments | Postgres, TanStack Query on screen | live events (area-scoped) + 1–3 min `staleTime` |
| Counts for badges | count endpoints | 60 s poll + events |
| Reports, profit | Postgres queries | on open; rollup tables when a query passes ~300 ms at real volume (roadmap) |
| Reference data (governorates, company) | Query cache, never live-refreshed | session |

No Redis data cache: Postgres with the right indexes answers in single-digit
milliseconds at current and 10× volume (§ audit measurements), and a second copy
would need its own invalidation.

## 6. Analytics

Postgres read models (rollup tables refreshed by the sync, or materialized
views refreshed concurrently) before any warehouse. Meta Ads spend lands in a
`marketing_spend_daily(org, account, campaign, date, spend, currency,
attribution_window)` table, joined to orders by day for ROAS; account timezone
is kept, data older than 28 days is treated as final.

## 7. When to change this design

| Signal | Then |
| --- | --- |
| Inbox oldest-waiting > 1 min for a day | raise worker batch/concurrency; then a second worker process |
| Sync run > 10 min at steady state | per-business concurrency; bulk operations for full pulls |
| Any list query p95 > 300 ms | index/rollup for that query |
| > 20 businesses or several stores per business | multi-store migration (§8) |

## 8. Multi-store (designed, not migrated)

Today one Shopify store per organization (`shopify_connections.organization_id`
unique by usage). Migration, additive and in steps:

1. `shopify_connections` gets a stable `id` used as `connection_id` (exists).
2. Link tables (`shopify_product_links`, `shopify_order_imports`, customer and
   location links) get a nullable `connection_id`, backfilled with the single
   connection, then made not null; unique keys become `(organization_id,
   connection_id, shopify_id)`.
3. Sync state columns (`orders_pulled_at`, …) stay on the connection row.
4. Inbox and outbox rows carry `connection_id`; webhook URLs include it.
5. Locations already map per store (`SHOPIFY-<id>`); prefix with the connection
   when a second store is added.

## 9. Security and tenancy

- Credentials stay encrypted in the DB; never logged (the throttle log prints
  shop and timing only). Webhook payloads are not returned by the inbox list
  API (customer data); retention 30 days for processed rows.
- Inbox and outbox tables use RLS in the array form; writes from webhooks and
  workers run as the server.
- The write guard still refuses any Shopify write not inside `asPersonEdit`.
