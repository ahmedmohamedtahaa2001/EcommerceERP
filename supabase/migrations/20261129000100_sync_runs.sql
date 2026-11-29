-- =============================================================================
-- Whole-system sync runs. One row per run of the sync orchestrator
-- (products → stock → orders → deliveries), whatever started it: a person
-- (manual), the hourly schedule, or a change made in SATURN. Rows are written
-- by the API's service context only; members with orders:read can see them.
-- =============================================================================
create table sync_runs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  trigger         text not null check (trigger in ('manual', 'scheduled', 'change', 'startup')),
  status          text not null check (status in ('running', 'success', 'partial', 'failed')),
  requested_by    uuid,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  duration_ms     integer,
  steps           jsonb not null default '[]'::jsonb,
  error           text
);
create index sync_runs_recent_idx on sync_runs (organization_id, started_at desc);

alter table sync_runs enable row level security;
create policy sync_runs_read on sync_runs for select
  using (app_has_perm(organization_id, 'orders:read'));
revoke all on sync_runs from public, anon, authenticated;
grant select on sync_runs to ops_app;
