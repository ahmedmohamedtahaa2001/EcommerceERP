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

## R2 — done on `feature/roadmap-r2` (2026-12-17)

1. Products, Stock availability and Movements load page by page from the
   server (movements newest first); product pickers search as you type;
   Analytics and the dashboard read counts. Bulk edit still loads the whole
   catalogue on purpose (it selects across all products).
2. Cancel signals passed for every list changed in R2 and the Health page.
   **Open:** the remaining screens' queries.
3. Bosta matching panel: page matched in 3 queries; Bosta's list cached
   5 min with a Refresh button. (A stored copy of unmatched Bosta deliveries
   would remove the live call entirely: needs a table; not done.)
4. Customer pull keeps a SATURN edit on read-only stores.
5. Shopify `/changes` webhook goes through the inbox.
6. Audit log cursor paging (server bug fixed); `/to-ship` already capped at 200.
7. Local load measurements at 100k orders: see CHANGELOG.

## Later (R3+)

- Rollup tables for profit/analytics when a report query passes ~300 ms.
- Multi-store migration (`SATURN_DATA_ARCHITECTURE.md` §8).
- Odoo connector (JSON-2), then Meta Ads insights (read-only).
- Shopify bulk operations for the daily full product pull once the catalogue
  passes ~25k variants.
