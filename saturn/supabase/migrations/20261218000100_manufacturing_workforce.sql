-- =============================================================================
-- Manufacturing, Phase 3b: lines, workers and skills, who did the work,
-- shifts and handover notes, downtime, and daily line targets.
-- Spec: docs/plans/2026-12-14-manufacturing.md (Phase 3b).
--
-- Workers are floor staff, most without a SATURN login: a badge code and a
-- name only (no wages or personal details here). A worker may be linked to
-- a SATURN user.
-- =============================================================================

create table mfg_lines (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  code            text not null check (length(code) between 1 and 40),
  name            text not null check (length(name) between 1 and 200),
  department      text not null,
  work_center_id  uuid,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  foreign key (work_center_id, organization_id) references mfg_work_centers (id, organization_id)
);

create table mfg_workers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  code            text not null check (length(code) between 1 and 40),
  name            text not null check (length(name) between 1 and 200),
  department      text,
  line_id         uuid,
  user_id         uuid references users(id) on delete set null,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  foreign key (line_id, organization_id) references mfg_lines (id, organization_id)
);

create table mfg_worker_skills (
  organization_id uuid not null references organizations(id) on delete cascade,
  worker_id       uuid not null,
  operation_id    uuid not null,
  level           text not null check (level in ('learning','able','skilled','trainer')),
  updated_at      timestamptz not null default now(),
  primary key (worker_id, operation_id),
  foreign key (worker_id, organization_id) references mfg_workers (id, organization_id) on delete cascade,
  foreign key (operation_id, organization_id) references mfg_operations (id, organization_id) on delete cascade
);

create table mfg_shifts (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  code            text not null check (length(code) between 1 and 20),
  name            text not null check (length(name) between 1 and 100),
  starts_at       time not null,
  ends_at         time not null,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  check (starts_at <> ends_at)
);

-- Pieces a line should make on a (Cairo) day.
create table mfg_line_targets (
  organization_id uuid not null references organizations(id) on delete cascade,
  line_id         uuid not null,
  day             date not null,
  target_pieces   integer not null check (target_pieces > 0),
  set_by          uuid,
  updated_at      timestamptz not null default now(),
  primary key (line_id, day),
  foreign key (line_id, organization_id) references mfg_lines (id, organization_id) on delete cascade
);

-- A line (or a work center) stopped, and why. One open stoppage per line.
create table mfg_downtime (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  line_id         uuid,
  work_center_id  uuid,
  job_id          uuid,
  reason          text not null check (reason in ('machine','material','power','quality','no_operator','changeover','waiting_work','other')),
  notes           text,
  started_at      timestamptz not null default now(),
  ended_at        timestamptz,
  created_by      uuid,
  ended_by        uuid,
  created_at      timestamptz not null default now(),
  check (line_id is not null or work_center_id is not null),
  check (ended_at is null or ended_at >= started_at),
  foreign key (line_id, organization_id) references mfg_lines (id, organization_id),
  foreign key (work_center_id, organization_id) references mfg_work_centers (id, organization_id),
  foreign key (job_id, organization_id) references mfg_jobs (id, organization_id)
);
create unique index mfg_downtime_one_open_per_line on mfg_downtime (line_id) where ended_at is null and line_id is not null;
create unique index mfg_downtime_one_open_per_center on mfg_downtime (work_center_id) where ended_at is null and line_id is null;
create index mfg_downtime_day on mfg_downtime (organization_id, started_at desc);

-- What the next shift needs to know.
create table mfg_handovers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  day             date not null,
  shift_id        uuid,
  line_id         uuid,
  notes           text not null check (length(notes) between 1 and 4000),
  open_issues     text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  foreign key (shift_id, organization_id) references mfg_shifts (id, organization_id),
  foreign key (line_id, organization_id) references mfg_lines (id, organization_id)
);
create index mfg_handovers_day on mfg_handovers (organization_id, day desc, created_at desc);

-- Steps run on a line; runs remember the line and who did the work.
alter table mfg_jobs add column line_id uuid;
alter table mfg_jobs add constraint mfg_jobs_line_fk foreign key (line_id, organization_id) references mfg_lines (id, organization_id);
alter table mfg_job_runs add column line_id uuid;
alter table mfg_job_runs add constraint mfg_job_runs_line_fk foreign key (line_id, organization_id) references mfg_lines (id, organization_id);
create index mfg_job_runs_line_day on mfg_job_runs (organization_id, line_id, ended_at);

-- A run's workers and each one's share of its good pieces (a team shares).
create table mfg_run_workers (
  organization_id uuid not null references organizations(id) on delete cascade,
  run_id          uuid not null,
  worker_id       uuid not null,
  good_share      integer not null default 0 check (good_share >= 0),
  team_size       integer not null default 1 check (team_size >= 1),
  primary key (run_id, worker_id),
  foreign key (worker_id, organization_id) references mfg_workers (id, organization_id)
);
create index mfg_run_workers_worker on mfg_run_workers (organization_id, worker_id);

-- Row-level security: read with manufacturing:read. Setup (lines, workers,
-- skills, shifts, targets) is planning; downtime, handovers and run workers
-- are written from the floor too.
do $$
declare
  t text;
  keys text[];
begin
  foreach t in array array['mfg_lines','mfg_workers','mfg_worker_skills','mfg_shifts','mfg_line_targets',
                           'mfg_downtime','mfg_handovers','mfg_run_workers'] loop
    keys := case when t in ('mfg_downtime','mfg_handovers','mfg_run_workers')
                 then array['manufacturing:plan','manufacturing:approve','manufacturing:execute']
                 else array['manufacturing:plan','manufacturing:approve'] end;
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''manufacturing:read''))::uuid[]))',
      t || '_read', t);
    execute format(
      'create policy %I on %I for insert with check (organization_id = any ((select app_any_perm_orgs(%L::text[]))::uuid[]))',
      t || '_insert', t, keys);
    execute format(
      'create policy %I on %I for update using (organization_id = any ((select app_any_perm_orgs(%L::text[]))::uuid[])) with check (organization_id = any ((select app_any_perm_orgs(%L::text[]))::uuid[]))',
      t || '_update', t, keys, keys);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select, insert, update on %I to ops_app', t);
  end loop;
end $$;

-- Skills are replaced as a set: deleting a worker's skills is planning too.
create policy mfg_worker_skills_delete on mfg_worker_skills for delete
  using (organization_id = any ((select app_any_perm_orgs(array['manufacturing:plan','manufacturing:approve']))::uuid[]));
grant delete on mfg_worker_skills to ops_app;
