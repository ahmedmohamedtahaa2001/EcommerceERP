# Webhook-driven incremental sync: what SATURN has and what is missing

Status: **Batches 1–4 built** (2026-12-19). Batch 4 (`app/uninstalled`) follows
the owner's decision: keep all data, only stop syncing; see
`docs/architecture/shopify-app-lifecycle.md`.
Batch 3 limits runs by step, not by resource id: the incremental product and
order pulls already read only what changed since the last pull (10-min overlap).
Customer deletes were dropped from Batch 2: unlinking a customer would make a
writable store re-create them in Shopify, and keeping them is what SATURN wants.
Input: the owner's blueprint `shopify-webhook-incremental-sync-blueprint.md`
(Desktop). Its own rules say to begin with discovery and a plan, and to stop
for review before any schema change. This file is that first step.

Read with: `docs/architecture/SATURN_DATA_ARCHITECTURE.md` (the design the
blueprint mostly matches already), `CLAUDE.md` § Two-way sync.

## 1. Summary

Most of the blueprint's backend is **already in SATURN** and live since
2026-12-17. The parts that are missing, and worth building for one live store, are
small:

1. **Shopify deletes can take up to 24 hours to appear in SATURN.** The
   `products/delete` webhook only starts a normal sync. A normal sync reads
   products by `updated_at`, and a deleted product is not in that list. It is
   archived only by the daily full listing.
2. **A store-change webhook runs the whole sync** (every step) instead of
   reading the one product, order or customer that changed. This is fine at
   one store, but it is the biggest source of extra Shopify calls.
3. **Two GraphQL fields are deprecated in 2026-01.** The order webhook
   registration still uses `callbackUrl` and `endpoint`. The change webhooks
   already use `uri`.
4. **Some topics are missing:** `customers/delete`, `orders/cancelled` (covered
   today by `orders/updated`) and `app/uninstalled`.

The blueprint's client-side change log, cursor API and IndexedDB copy are a
much larger project. §4 recommends **not** building them now and explains why.

## 2. Current state compared with the blueprint

| Blueprint item | SATURN today | Where | Gap |
| --- | --- | --- | --- |
| Raw-body HMAC, constant-time compare | ✅ `X-Shopify-Hmac-Sha256` over the raw body, `timingSafeEqual` | `integrations/shopify/inbound.ts:68` | — |
| Known-shop validation | ✅ shop domain must equal the connected `shop_domain`; tenant in URL must exist | `service.ts` `checkSignature` | — |
| Durable inbox, persist before 200 | ✅ `integration_inbox`, unique `(org, provider, delivery_id)` | `webhook-inbox/service.ts` | — |
| Delivery-id dedup | ✅ `X-Shopify-Webhook-Id`; body hash fallback | `webhook-inbox/rules.ts` | `X-Shopify-Event-Id` stored but not used for dedup (one event, several subscriptions) — minor |
| DB-backed queue, `FOR UPDATE SKIP LOCKED` | ✅ blueprint "Option A"; no dual write | `webhook-inbox/service.ts` `claim` | — |
| Leases / crash recovery | ✅ stale `processing` rows reclaimed after 10 min | `reclaimStale` | — |
| Backoff with jitter, dead letter, replay | ✅ 8 tries, ±20 % jitter, `dead` shown on Health screen, retry API | `rules.ts`, `/integrations/health` | — |
| Payload privacy | ✅ change webhooks store only topic + resource id; list API hides payloads; 30-day retention | `routes.ts:199` | — |
| Fetch latest state, not trust payload | ✅ webhooks are hints, the sync reads Shopify | `sync-service.ts` | — |
| Per-resource targeted fetch + coalescing | ⚠️ coalesced per **business**, not per resource: debounce + min gap, one whole sync | `sync/scheduler.ts` | **Gap 2** |
| Stale-write protection | ✅ one sync per business (`tenantSyncLock`); forward-only order status; pull never overwrites a queued edit | `tenant-lock.ts`, `order-sync.ts` | — |
| Deletes / tombstones | ⚠️ product deletes found only by the daily full listing; customer deletes never | `product-sync.ts` `archiveUnlisted` | **Gap 1** |
| Bootstrap race | ✅ blueprint "Strategy A/C": webhooks + incremental pull with 10-min overlap + history chunks | `order-backfill.ts`, `product-sync.ts` | — |
| Reconciliation | ✅ hourly incremental sync; daily full product listing | `scheduler.ts` | Customer/order deletes are not reconciled |
| Bulk operations for large imports | ➖ not used; planned past ~25k variants | roadmap R3 | Not needed yet |
| Throttle handling | ✅ cost-bucket wrapper | `admin-throttle.ts` | — |
| Change log + monotonic cursor | ❌ none | — | See §4 (recommend: not now) |
| Realtime notification, not data | ✅ SSE "changed" events per tenant, area-scoped refetch, refresh after reconnect | `infrastructure/realtime/event-bus.ts`, `web/lib/realtime/useLiveUpdates.ts` | — |
| TanStack Query, scoped keys | ✅ installed and used | `apps/web` | — |
| IndexedDB persistent cache | ❌ none | — | See §4 (recommend: no) |
| Tenant isolation | ✅ RLS through `withOrg`; SSE subscribes per tenant | — | — |
| Metrics / Health | ✅ inbox counts, oldest waiting, failed/dead, sync runs | `contexts/integration/health` | Per-topic counts and "API calls per webhook" are not measured |
| Uninstall / compliance webhooks | ❌ | — | Custom app (token pasted by super admin); GDPR topics are needed only for public apps. `app/uninstalled` is worth having |

## 3. Plan (small batches, each ends with lint + typecheck + tests)

Nothing below changes the store: all of it is Shopify → SATURN reads, so the
write guard is untouched.

### Batch 1: fix deprecated webhook fields (no migration)
- `webhook-registration.ts`: the `ORDERS_CREATE` list/create use `uri`
  instead of `callbackUrl` / `endpoint { callbackUrl }`. Both forms were
  checked against 2026-01 with Shopify's validator: the old one passes with
  deprecation warnings, `uri` passes clean.
- Unit test for the URL matching.

### Batch 2: deletes arrive within seconds (no migration)
- Inbox handler `shopify:store-change`. For topic `products/delete` with a resource id:
  1. read `product(id)` from Shopify;
  2. if it returns `null` (it is really gone, so an older delivery cannot
     undo a re-create), archive that product with the rule
     `archiveUnlisted` already uses (never delete, keep orders and stock);
  3. emit `changed: products`.
- `customers/delete` (new topic): mark the customer unlinked from Shopify.
  Do not delete them: their orders keep pointing at them.
- A tombstone table is not needed. Archived products keep their link row,
  and the incremental pull never brings back a product Shopify does not
  return. Pure tests: "delete, then a stale update" and "delete arrives twice".

### Batch 3: targeted reads instead of a whole sync (no migration)
- `store-change` for `products/update|create` → run only the products step,
  limited to the ids waiting in the inbox (coalesced per resource id).
  `inventory_levels/update` → stock step only. `orders/updated` → orders
  step only. `customers/*` → customers step only.
- This keeps one sync per business (`tenantSyncLock`) and the same merge
  rules; it only skips steps that have nothing to do.
- Measure first: count Shopify calls per webhook today vs after (log line +
  Health card). Do not claim a gain without the numbers.

### Batch 4: `app/uninstalled` — done (migration `20261222000100_shopify_app_lifecycle.sql`)
- Mark the connection disconnected and stop scheduled syncs. Only the
  super admin reconnects (current rule). Needs the owner's decision on
  what happens to data (keep everything is the safe default).

### Not now (§4)
Change log + cursor API, IndexedDB replica, bulk operations.

## 4. Why not the change log, cursor and IndexedDB (yet)

The blueprint's own non-goals say: build the smallest reliable system,
measure before optimizing.

- **The console is server-paged.** Orders, products and customers load page by page
  from Postgres (R2). Postgres answers in milliseconds at 10× today's volume
  (`SATURN_DATA_ARCHITECTURE.md` §5). A browser copy would duplicate that and
  need its own invalidation.
- **Personal data.** Orders and customers hold names, phones and addresses.
  Keeping them in IndexedDB on shared warehouse PCs is a privacy risk the
  blueprint itself flags (§13.3).
- **Correctness cost.** A commit-ordered per-shop sequence needs every
  writer (sync, people's edits, the factory, Bosta) to append to the log in the same
  transaction. That touches most modules and many DB triggers.
- **The current recovery path already works:** SSE says "something changed in
  area X", TanStack refetches what is on screen, and the client refreshes after a reconnect.

When to revisit: more than 20 businesses, a mobile/offline app, or a measured
problem with refetch cost (blueprint §18 benchmark plan).

## 5. Decisions needed from the owner

1. Are **instant updates** (the change webhooks) switched on for
   je-x-store today? If not, Batches 2–3 only help once the super admin
   turns them on.
2. Which batches to build: 1–2 (recommended), 1–3, or all four.
3. `app/uninstalled`: keep all data and only stop syncing? (recommended)

## 6. Sources checked

| Claim | Source | Version |
| --- | --- | --- |
| `WebhookSubscriptionInput.uri` replaces deprecated `callbackUrl` | shopify.dev/docs/api/admin-graphql/2026-01/input-objects/WebhookSubscriptionInput (searched + validated with Shopify AI Toolkit) | 2026-01 |
| Current registration queries are valid, with deprecation warnings | Shopify AI Toolkit `validate` | 2026-01 |
| Delivery id stable across retries | already cited in `webhook-inbox/rules.ts` ("Verify webhook deliveries") | — |

## 7. Measured on the live store after the release (2026-12-19, 20:20)

Not changed in this release, written down for the next decision:

1. **Full syncs run back to back, not hourly.** 227 runs in 24 h. Bosta's
   delivery history is not finished (`bosta_connections.history_done =
   false`), and `historyPendingTenants` makes every scheduler tick (5 min)
   start a *full* sync, Shopify steps included. Suggested fix: while only
   Bosta history is pending, run only the deliveries step (a new targeted
   area), and keep the hourly full run.
2. **The customers step takes ~230 s every run** and reports "675 updated
   from Shopify" each time with nothing changed, so it rewrites the same
   customers. Suggested fix: compare before writing (hash, like products) and
   pull customers incrementally by `updated_at`.

Both would cut most of today's Shopify calls and database writes. Measure
before and after with the per-run `shopifyCalls` already in each audit entry.

**Done (same day).** Cause of 1: Bosta ignores the page number, so the
history never ended; the sync now stops at a page of repeats, and history
continues as a "history"-only run, never a full sync. Cause of 2: customers
whose Shopify phone/email belongs to another customer were "taken" every run
without anything changing, and two Shopify customers sharing a phone swapped
the link each run; both fixed (no write when nothing changes, the link stays).
Incremental customer pulls by `updated_at` were not needed and not added.
