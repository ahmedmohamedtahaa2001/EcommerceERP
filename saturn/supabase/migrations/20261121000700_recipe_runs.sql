-- =============================================================================
-- Automation recipes (Nexus comparison): one business event → one action.
-- Each run is logged once per (recipe, source event), which both makes the
-- runner safe to repeat and powers the run inspector.
-- =============================================================================
create table recipe_runs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  recipe          text not null,
  source_id       uuid not null,
  order_id        uuid references orders(id) on delete set null,
  status          text not null check (status in ('sent', 'simulated', 'skipped', 'failed')),
  channel         text,
  recipient       text,
  detail          text,
  created_at      timestamptz not null default now(),
  unique (organization_id, recipe, source_id)
);
create index recipe_runs_recent_idx on recipe_runs (organization_id, created_at desc);

alter table recipe_runs enable row level security;
create policy recipe_runs_read on recipe_runs for select
  using (app_has_perm(organization_id, 'orders:read'));
revoke all on recipe_runs from public, anon, authenticated;
grant select on recipe_runs to ops_app;
