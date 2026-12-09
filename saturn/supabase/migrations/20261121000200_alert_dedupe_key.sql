-- =============================================================================
-- Team alerts posted by automations (n8n, etc.) through POST /v1/alerts.
--
-- `dedupe_key` lets a sender say "this is the same alert" (e.g. low stock for
-- one SKU) so a retried or repeated post within 24 hours does not create a
-- second row. `source` records who raised it ('system' for the built-in KPI
-- thresholds, otherwise the automation's name). The alerts table is already
-- in rls_map, so no RLS change is needed.
-- =============================================================================

alter table alerts
  add column dedupe_key text check (dedupe_key is null or length(dedupe_key) between 1 and 200),
  add column source     text not null default 'system' check (length(source) between 1 and 64);

create index alerts_dedupe_idx
  on alerts (organization_id, kind, dedupe_key, triggered_at desc)
  where dedupe_key is not null;

create index alerts_open_idx
  on alerts (organization_id, triggered_at desc)
  where acknowledged_at is null;
