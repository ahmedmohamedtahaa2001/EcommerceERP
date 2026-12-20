# Integration Health Center

The console page `/integrations/health` (and `/integrations/health/shopify`,
`/integrations/health/bosta`) answers five questions: are the integrations
connected, is a sync running, when did data last update, what failed, and is
SATURN's data up to date. It is a **read-only layer** over data the sync
already stores. It never runs, schedules or retries a sync on its own, and
it adds no table and no migration.

## Where things are

| Layer | File |
| --- | --- |
| Rules (pure, unit-tested) | `apps/api/src/contexts/integration/health/center-rules.ts` |
| Reads (SQL, `withOrg`) | `apps/api/src/contexts/integration/health/center-service.ts` |
| Routes | `apps/api/src/contexts/integration/health/routes.ts` |
| Contract (Zod, used by API tests and console types) | `packages/contracts/src/integration-health.ts` |
| Console | `apps/web/src/pages/integrations/health/` |
| Tests | `tests/integration-health-center-rules.test.ts` (20), `tests/integration-health-center.integration.test.ts` (7, DB), `pages/integrations/health/health-center.test.tsx` (8) |

The first, compact `GET /v1/integrations/health` stays as it was, for
consoles opened before this release (and the dashboard).

## API

All need `orders:read` (the row security of `sync_runs`). Every query filters
by the caller's business and runs through `withOrg`, so row security applies
as well: another business's runs are invisible even if its id is passed.

| Route | What |
| --- | --- |
| `GET /v1/integrations/health/overview` | Summary figures, each integration's connection and sync (separately), freshness per area, open issues, the active run and next scheduled sync |
| `GET /v1/integrations/health/runs` | Run history, newest first. Filters: `from`/`to` (`YYYY-MM-DD`, with `tz`), `status`, `trigger` (comma lists), `provider`. Keyset paged: `cursor`, `limit` ≤ 100. Bad input → 400 `{error}` |
| `GET /v1/integrations/health/runs/:id` | One run with every step; 404 when not this business's |
| `GET /v1/integrations/health/metrics` | Runs per day by result, full-run durations, per-step attempts and failures; `from`/`to`/`tz`, at most 92 days (default 14) |

### Hidden is not zero

Webhook (inbox) and dead-letter rows are readable with `settings:manage`
only. For anyone else those counts are `null`, `visibility.webhooks` is
false, the console shows "Hidden" and the integration's state is
**Unknown** when nothing else is wrong, never Healthy. Background work (no
signed-in user) sees everything for the business it names.

## Rules

### Connection (does the link work?)

- Shopify: no row, or no auth set → `not-set-up`; inactive or uninstalled →
  `disconnected`; last connection test returned an error → `error`;
  otherwise `connected`.
- Bosta: no row → `not-set-up`; inactive → `disconnected`; otherwise
  `connected`. A failed Bosta pass is a **sync** failure (deliveries
  freshness), not a connection error: SATURN cannot tell a bad key from a
  Bosta outage.

### Sync (did reading work?)

- **Running**: the business's sync lock is held (`pg_locks`, any server),
  from `SyncService.observe`. No time limit; a run that holds its lock for
  three hours is still running. A `running` row whose lock nobody holds is
  shown as "being closed" (the stale-run recovery closes it within 5 min).
- Otherwise the newest finished run that concerns the integration:
  Shopify, only **full** runs (a store-change run that refreshed orders
  alone says nothing about products); Bosta, runs where the deliveries step
  ran; an interrupted run concerns both. Result for the integration's own
  steps: all succeeded → success, all failed → failed, else partial.
  Interrupted is never a success. Runs stored before 2026-12-22 as
  `failed` with "Interrupted (the server restarted)." count as interrupted.

### Freshness (is the data up to date?)

Per area: Shopify orders, products, stock, customers, costs; Bosta
deliveries. Measured from each step's own result inside `sync_runs.steps`
over the last **30 days** (window), plus:

- Bosta's own pass every few minutes (`bosta_connections.last_synced_at`;
  a success only when `last_sync_error` is empty);
- Shopify's pull marks (`orders_pulled_at`, `products_pulled_at`), shown as
  "Shopify changes read up to".

Age = now − **start** of the newest successful refresh (the safe bound: the
data reflects the source at some moment during that step). A successful
step that changed nothing is a successful refresh. A newer failed attempt
does not make data fresh; it is shown beside it.

| Level | Rule |
| --- | --- |
| fresh | age ≤ target (2 h for every area: hourly full sync + slack) |
| late | target < age ≤ 3 × target |
| stale | age > 3 × target |
| never | no successful refresh in the window |
| unknown | not measurable |

`failureStreak` = attempts that failed in a row since the newest success
(a clean Bosta pass newer than them ends it).

### Issues

| Category | Severity | When | Action offered |
| --- | --- | --- | --- |
| disconnected | critical | link inactive / uninstalled | Shopify: ask the platform admin (only they re-link); Bosta: Integrations page |
| connection-error | critical | last Shopify connection test failed | same |
| never-synced | critical | connected, no result, nothing ever refreshed | Sync now |
| sync-failed | critical | integration's part of the last result failed | Open the run |
| sync-partial | warning | partial | Open the run |
| sync-interrupted | warning | last result interrupted and no run going | Sync now |
| repeated-failure | critical | a step failed ≥ 3 times in a row | Open sync activity (problems) |
| data-stale / data-late | critical / warning | freshness level | Sync now (or wait, while one runs) |
| failed-edits | critical | edits Shopify refused after retries | Review and retry (settings:write, confirmed) |
| slow-edits | warning | oldest waiting edit > 90 min | Sync now |
| dead-webhooks | critical | inbox gave up (settings:manage to see) | Review and retry (confirmed) |
| slow-webhooks | warning | oldest waiting webhook > 10 min | retried automatically |
| failed-imports | critical | Shopify orders not imported | retried automatically each sync |

A button appears only when the person's role can use it; otherwise the row
says who can. Retrying an edit or a webhook asks for confirmation first
(it changes data) and uses the existing audited routes.

### Overall state (one per integration)

In this order: **Disconnected** (not set up or link lost) → **Attention
Required** (any critical issue) → **Degraded** (any warning) → **Unknown**
(counts hidden from the caller) → **Syncing** (lock held, nothing wrong) →
**Healthy**. A running sync never hides a problem; the sync state is shown
beside the overall state.

## Metrics

- Runs per day by result, in the viewer's time zone; every day listed.
- Success rate = success ÷ (success + partial + failed + interrupted) over
  the range; running runs are left out; null with nothing finished. The
  console shows "x of y" next to the percentage.
- Durations: median, 95th percentile (nearest rank) and longest of
  **finished full runs** only; targeted runs take seconds and would hide a
  slow hourly sync.
- Failures by step: attempts (not skipped) and failures per step.

Measured: everything above. Not available, so not shown: records processed
as numbers (steps store only a text summary, shown as written), per-run
Shopify API call counts (audit log only), Bosta's own passes as history
rows, account names for Bosta.

## Refresh and cost

The overview is polled every 60 s (10 s while a sync runs), paused while
the tab is hidden, and refreshed on every sync event from the existing
event stream. History is one page at a time (keyset), never the whole
table. All queries use `sync_runs (organization_id, started_at desc)`;
freshness expands only the last 30 days of runs.

## Known limits

- Step summaries and errors are stored in English and shown as written.
- A business with hundreds of store-change runs a day expands more rows for
  freshness; fine at today's volume, watch it with more stores.
- Webhook health per topic, and Shopify webhook subscription state, are not
  measured.
- `dlq_entries` is shown as a count only; nothing in the API writes to it
  today.
