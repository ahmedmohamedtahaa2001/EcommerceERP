# SATURN — implementation roadmap (data & integrations)

## Done on `feature/data-architecture` (not merged, not deployed)

| Batch | What | Migrations |
| --- | --- | --- |
| B — sync reliability | Shopify throttle wrapper; manual pulls run as the server (echo fix); Bosta shared lock, forward-only status, create idempotency; pending-writes lifecycle + list/retry API; product watermark, failed-import retry, stock double-count, history step last; scheduler guard | `20261221000100_pending_writes_lifecycle.sql` |
| C — webhook inbox | `integration_inbox`; Shopify order and Bosta webhooks verify → store once → 200 → worker; retries with backoff, dead after 8, retry API | `20261221000200_integration_inbox.sql` |
| D — console speed (part) | live refresh scoped to changed areas; exceptions count endpoint for the top bar; trigram search indexes | `20261221000300_search_trigram_indexes.sql` |
| E — Integration Health | `GET /v1/integrations/health`; `/integrations/health` page (ar/en) with retry buttons | — |
| A — documents | this folder's `SATURN_*.md` | — |

Deploy order: apply the three migrations to the live DB → push → watch the
Health screen for a day. Owner approval needed for each step.

## Next (R2) — open items from the audit

1. Server-side paging for Products, Availability, Movements (movements keyset
   newest first) and a search-as-you-type product picker; remove
   `fetchAllPages` from those screens.
2. Pass the TanStack `signal` into every `queryFn` (started in the Health page).
3. Bosta matching panel: read stored shipments, live call only on Refresh; fix N+1.
4. Customer pull: don't advance the baseline past a waiting SATURN edit on read-only stores.
5. Route the Shopify `/changes` webhook through the inbox too (today it only
   asks for a sync, which is already cheap and safe to repeat).
6. Audit log cursor paging; `/to-ship` limit + cursor.
7. Load test locally (`scripts/perf/load.mjs`) with 100k / 500k orders seed;
   publish numbers in the audit doc.

## Later (R3+)

- Rollup tables for profit/analytics when a report query passes ~300 ms.
- Multi-store migration (`SATURN_DATA_ARCHITECTURE.md` §8).
- Odoo connector (JSON-2), then Meta Ads insights (read-only).
- Shopify bulk operations for the daily full product pull once the catalogue
  passes ~25k variants.
