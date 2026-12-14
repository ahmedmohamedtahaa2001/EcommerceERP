-- =============================================================================
-- Manufacturing, Phase 3: bundles on the floor, and holding an order.
-- Spec: docs/plans/2026-12-14-manufacturing.md (Phase 3).
--
-- A bundle is recorded at a step as one run on that step's job, so the job
-- counts (and the "never more than reached a step" rule) stay the single
-- truth. Rework and held pieces split off into child bundles; scrap leaves.
-- =============================================================================

-- ---- Holding an order --------------------------------------------------------
alter table mfg_orders drop constraint mfg_orders_status_check;
alter table mfg_orders add constraint mfg_orders_status_check
  check (status in ('draft','released','in_progress','on_hold','completed','cancelled'));
alter table mfg_orders
  add column hold_reason text,
  add column held_from   text check (held_from in ('released','in_progress')),
  add column held_by     uuid,
  add column held_at     timestamptz,
  add constraint mfg_orders_hold_shape check (status <> 'on_hold' or (held_from is not null and held_at is not null));

-- ---- Bundles move ----------------------------------------------------------
-- `pieces`: what the bundle holds now (good pieces go on; the rest split off
-- or are scrapped). `quantity` stays what it started with. Status `split`:
-- every piece went into child bundles (nothing good went on).
alter table mfg_bundles drop constraint mfg_bundles_status_check;
alter table mfg_bundles add constraint mfg_bundles_status_check
  check (status in ('cut','in_progress','rework','hold','split','done','scrapped','cancelled'));
alter table mfg_bundles
  add column pieces            integer,
  add column parent_bundle_id  uuid,
  add column origin            text not null default 'cut' check (origin in ('cut','rework','hold')),
  -- The step where a child bundle split off (its pieces wait there).
  add column origin_job_id     uuid,
  -- Steps the bundle went through before it was born (a child's parent's).
  add column inherited_steps   text[] not null default '{}',
  -- Who holds it: the step it was last received at or recorded at.
  add column holder_job_id     uuid,
  add column received_by       uuid,
  add column received_at       timestamptz,
  add column updated_at        timestamptz not null default now();
update mfg_bundles set pieces = quantity where pieces is null;
alter table mfg_bundles alter column pieces set not null;
alter table mfg_bundles add constraint mfg_bundles_pieces_check check (pieces >= 0 and pieces <= quantity);
alter table mfg_bundles
  add constraint mfg_bundles_parent_fk foreign key (parent_bundle_id, organization_id)
    references mfg_bundles (id, organization_id),
  add constraint mfg_bundles_origin_job_fk foreign key (origin_job_id, organization_id)
    references mfg_jobs (id, organization_id),
  add constraint mfg_bundles_holder_fk foreign key (holder_job_id, organization_id)
    references mfg_jobs (id, organization_id),
  add constraint mfg_bundles_child_shape check ((origin = 'cut') = (parent_bundle_id is null)),
  add constraint mfg_bundles_child_origin check (origin = 'cut' or origin_job_id is not null);
-- Child bundles (rework/hold) come from a step, not from a lay's roll, but
-- keep the lay and roll of their parent.
create index mfg_bundles_parent on mfg_bundles (organization_id, parent_bundle_id);
create index mfg_bundles_floor on mfg_bundles (organization_id, mo_id, status);

-- What happened to each bundle, in order: received at a step, recorded at a
-- step (with its run), split, settled. A bundle is recorded once per step.
create table mfg_bundle_events (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  bundle_id        uuid not null,
  mo_id            uuid not null,
  job_id           uuid not null,
  kind             text not null check (kind in ('received','recorded','split','settled')),
  good             integer not null default 0 check (good >= 0),
  rework           integer not null default 0 check (rework >= 0),
  scrap            integer not null default 0 check (scrap >= 0),
  hold             integer not null default 0 check (hold >= 0),
  run_id           uuid,
  settlement_id    uuid,
  child_bundle_id  uuid,
  notes            text,
  idempotency_key  text,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  foreign key (bundle_id, organization_id) references mfg_bundles (id, organization_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id),
  foreign key (job_id, organization_id) references mfg_jobs (id, organization_id),
  foreign key (child_bundle_id, organization_id) references mfg_bundles (id, organization_id)
);
create index mfg_bundle_events_bundle on mfg_bundle_events (organization_id, bundle_id, created_at);
create unique index mfg_bundle_events_once_per_step on mfg_bundle_events (bundle_id, job_id) where kind = 'recorded';
create unique index mfg_bundle_events_idempotency on mfg_bundle_events (organization_id, idempotency_key)
  where idempotency_key is not null;

alter table mfg_job_runs add column bundle_id uuid;
alter table mfg_job_runs add constraint mfg_job_runs_bundle_fk foreign key (bundle_id, organization_id)
  references mfg_bundles (id, organization_id);
alter table mfg_job_settlements add column bundle_id uuid;
alter table mfg_job_settlements add constraint mfg_job_settlements_bundle_fk foreign key (bundle_id, organization_id)
  references mfg_bundles (id, organization_id);

alter table mfg_bundle_events enable row level security;
create policy mfg_bundle_events_read on mfg_bundle_events for select
  using (organization_id = any ((select app_perm_orgs('manufacturing:read'))::uuid[]));
create policy mfg_bundle_events_insert on mfg_bundle_events for insert
  with check (organization_id = any ((select app_any_perm_orgs(array['manufacturing:plan','manufacturing:approve','manufacturing:execute']))::uuid[]));
revoke all on mfg_bundle_events from public, anon, authenticated;
grant select, insert on mfg_bundle_events to ops_app;
