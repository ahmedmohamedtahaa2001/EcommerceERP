-- =============================================================================
-- Manufacturing, Phase 1: the factory side of SATURN.
-- Spec: docs/plans/2026-12-14-manufacturing.md.
--
-- 1. Permissions manufacturing:{read,plan,approve,execute}, granted to the
--    owner, manager, warehouse supervisor (read) and viewer (read), and three
--    new system roles: production manager, production supervisor and
--    production operator (existing businesses and new ones).
-- 2. Engineering: work centers, operation templates, materials, BOM and
--    routing versions (routing = steps + links, a graph).
-- 3. Planning: production demand (from a sales order or for stock).
-- 4. Production: manufacturing orders (with frozen BOM/routing snapshots),
--    lines per variant, demand allocations, operation jobs and their links,
--    runs and settlements.
--
-- Every table is organization-scoped, with row-level security in the
-- once-per-statement array form. Nothing here touches Shopify: no trigger
-- queues a write, and no existing table changes.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permissions and roles
-- -----------------------------------------------------------------------------
insert into permissions (key, module, description) values
  ('manufacturing:read',    'manufacturing', 'View manufacturing setup, plans, orders and shop floor'),
  ('manufacturing:plan',    'manufacturing', 'Set up the factory, plan demand and create manufacturing orders'),
  ('manufacturing:approve', 'manufacturing', 'Activate BOM and routing versions; release, cancel and complete manufacturing orders'),
  ('manufacturing:execute', 'manufacturing', 'Record work on operation jobs (shop floor)')
on conflict (key) do nothing;

-- Existing system roles in every business.
insert into role_permissions (organization_id, role_id, permission_key)
select r.organization_id, r.id, k.key
  from roles r
  join lateral unnest(case r.name
         when 'owner' then array['manufacturing:read','manufacturing:plan','manufacturing:approve','manufacturing:execute']
         when 'manager' then array['manufacturing:read','manufacturing:plan','manufacturing:approve','manufacturing:execute']
         when 'warehouse_supervisor' then array['manufacturing:read']
         when 'viewer' then array['manufacturing:read']
         else array[]::text[]
       end) as k(key) on true
 where r.is_system
on conflict do nothing;

-- New system roles in every existing business.
insert into roles (organization_id, name, display_name_ar, display_name_en, all_locations, is_system)
select o.id, x.name, x.ar, x.en, false, true
  from organizations o
 cross join (values
   ('production_manager',    'مدير الإنتاج',  'Production manager'),
   ('production_supervisor', 'مشرف الإنتاج',  'Production supervisor'),
   ('production_operator',   'عامل الإنتاج',  'Production operator')
 ) as x(name, ar, en)
on conflict (organization_id, name) do nothing;

insert into role_permissions (organization_id, role_id, permission_key)
select r.organization_id, r.id, k.key
  from roles r
  join lateral unnest(case r.name
         when 'production_manager' then array['manufacturing:read','manufacturing:plan','manufacturing:approve',
           'manufacturing:execute','catalog:read','warehouses:read','inventory:read','orders:read','reports:read']
         when 'production_supervisor' then array['manufacturing:read','manufacturing:execute','catalog:read',
           'warehouses:read','inventory:read']
         when 'production_operator' then array['manufacturing:read','manufacturing:execute','catalog:read']
         else array[]::text[]
       end) as k(key) on true
 where r.is_system and r.name like 'production\_%'
on conflict do nothing;

-- New businesses: the same roles, from the same function as before (latest
-- version: 20261209000200), with the manufacturing grants added.
create or replace function seed_org_roles(p_org uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
  rid uuid;
begin
  for t in select * from (values
    ('owner',                 'المالك',            'Owner',                 true),
    ('manager',               'المدير',            'Manager',               false),
    ('warehouse_supervisor',  'مشرف المخزن',       'Warehouse supervisor',  true),
    ('warehouse',             'موظف المخزن',       'Warehouse staff',       false),
    ('sales_agent',           'مندوب المبيعات',     'Sales agent',           false),
    ('support',               'خدمة العملاء',       'Support agent',         false),
    ('finance',               'المالية',           'Finance',               false),
    ('viewer',                'مشاهد',             'Viewer',                false),
    ('production_manager',    'مدير الإنتاج',       'Production manager',    false),
    ('production_supervisor', 'مشرف الإنتاج',       'Production supervisor', false),
    ('production_operator',   'عامل الإنتاج',       'Production operator',   false)
  ) as x(name, ar, en, all_loc) loop
    insert into roles (organization_id, name, display_name_ar, display_name_en, all_locations, is_system)
    values (p_org, t.name, t.ar, t.en, t.all_loc, true)
    returning id into rid;

    insert into role_permissions (organization_id, role_id, permission_key)
    select p_org, rid, k from unnest(case t.name
      when 'owner' then (select array_agg(key) from permissions)
      when 'manager' then array['shipments:read','catalog:read','catalog:create','catalog:update','catalog:import',
        'catalog:export','warehouses:read','inventory:read','inventory:receive','inventory:putaway',
        'inventory:count','inventory:adjust','inventory:transfer','inventory:receive_transfer',
        'inventory:export','orders:read','orders:create','orders:update','orders:cancel',
        'orders:export','shipments:manage','customers:read','customers:read_pii','customers:update',
        'payments:read','refunds:request','purchasing:read','purchasing:manage','reports:read',
        'audit:read','users:read','users:manage',
        'manufacturing:read','manufacturing:plan','manufacturing:approve','manufacturing:execute']
      when 'warehouse_supervisor' then array['shipments:read','catalog:read','warehouses:read','warehouses:manage',
        'inventory:read','inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
        'inventory:approve','inventory:transfer','inventory:receive_transfer','inventory:export',
        'orders:read','shipments:manage','purchasing:read','purchasing:manage','reports:read',
        'manufacturing:read']
      when 'warehouse' then array['shipments:read','catalog:read','warehouses:read','inventory:read',
        'inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
        'inventory:transfer','inventory:receive_transfer','orders:read','shipments:manage']
      when 'sales_agent' then array['shipments:read','catalog:read','inventory:read','orders:read','orders:create',
        'orders:update','orders:cancel','customers:read','customers:read_pii','customers:update',
        'payments:read','reports:read']
      when 'support' then array['shipments:read','catalog:read','orders:read','orders:update','customers:read',
        'customers:read_pii','customers:update','payments:read','refunds:request']
      when 'finance' then array['catalog:export','inventory:read','inventory:export','orders:read',
        'orders:export','customers:read','payments:read','payments:record','refunds:request',
        'refunds:approve','purchasing:read','reports:read','reports:finance','audit:read']
      when 'viewer' then array['shipments:read','catalog:read','warehouses:read','inventory:read','orders:read',
        'customers:read','payments:read','reports:read','manufacturing:read']
      when 'production_manager' then array['manufacturing:read','manufacturing:plan','manufacturing:approve',
        'manufacturing:execute','catalog:read','warehouses:read','inventory:read','orders:read','reports:read']
      when 'production_supervisor' then array['manufacturing:read','manufacturing:execute','catalog:read',
        'warehouses:read','inventory:read']
      when 'production_operator' then array['manufacturing:read','manufacturing:execute','catalog:read']
    end) as k;
  end loop;
end $$;

revoke execute on function seed_org_roles(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Engineering
-- -----------------------------------------------------------------------------
-- Yearly counters for document numbers (MO-2026-0001, DM-2026-0001).
create table mfg_sequences (
  organization_id uuid not null references organizations(id) on delete cascade,
  kind            text not null check (kind in ('MO', 'DM')),
  year            integer not null,
  last_value      integer not null default 0,
  primary key (organization_id, kind, year)
);

create table mfg_work_centers (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null references organizations(id) on delete cascade,
  code                     text not null check (length(code) between 1 and 40),
  name                     text not null check (length(name) between 1 and 200),
  department               text not null check (department in
                             ('cutting','sewing','washing','printing','embroidery','finishing','packing','other')),
  capacity_minutes_per_day integer not null default 0 check (capacity_minutes_per_day >= 0),
  hourly_rate_minor        integer not null default 0 check (hourly_rate_minor >= 0),
  active                   boolean not null default true,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id)
);

create table mfg_operations (
  id                     uuid primary key default gen_random_uuid(),
  organization_id        uuid not null references organizations(id) on delete cascade,
  code                   text not null check (length(code) between 1 and 40),
  name                   text not null check (length(name) between 1 and 200),
  department             text not null check (department in
                           ('cutting','sewing','washing','printing','embroidery','finishing','packing','other')),
  default_work_center_id uuid,
  standard_minutes       numeric(10,2) not null default 0 check (standard_minutes >= 0),
  execution_type         text not null default 'in_house' check (execution_type in ('in_house','outsourced')),
  qc_required            boolean not null default false,
  instructions           text,
  active                 boolean not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  foreign key (default_work_center_id, organization_id) references mfg_work_centers (id, organization_id)
);

create table mfg_materials (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null references organizations(id) on delete cascade,
  code                text not null check (length(code) between 1 and 60),
  name                text not null check (length(name) between 1 and 200),
  category            text not null check (category in ('fabric','trim','thread','label','packaging','chemical','other')),
  unit                text not null check (unit in ('m','cm','kg','g','piece','cone','roll','liter')),
  standard_cost_minor integer not null default 0 check (standard_cost_minor >= 0),
  notes               text,
  active              boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id)
);

-- BOM versions per product: draft -> active -> archived. One active per product.
create table mfg_boms (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  product_id      uuid not null references products(id),
  version         integer not null check (version > 0),
  status          text not null default 'draft' check (status in ('draft','active','archived')),
  notes           text,
  created_by      uuid,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, product_id, version),
  unique (id, organization_id)
);
create unique index mfg_boms_one_active on mfg_boms (organization_id, product_id) where status = 'active';

create table mfg_bom_lines (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references organizations(id) on delete cascade,
  bom_id             uuid not null,
  material_id        uuid not null,
  quantity_per_piece numeric(14,4) not null check (quantity_per_piece > 0),
  waste_percent      numeric(6,2) not null default 0 check (waste_percent >= 0 and waste_percent <= 100),
  variant_id         uuid references variants(id),
  notes              text,
  position           integer not null default 0,
  foreign key (bom_id, organization_id) references mfg_boms (id, organization_id) on delete cascade,
  foreign key (material_id, organization_id) references mfg_materials (id, organization_id)
);
create index mfg_bom_lines_bom_idx on mfg_bom_lines (bom_id, position);

-- Routing versions per product. Steps are nodes, links are edges (a DAG,
-- checked by the API before a version is activated).
create table mfg_routings (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  product_id      uuid not null references products(id),
  version         integer not null check (version > 0),
  status          text not null default 'draft' check (status in ('draft','active','archived')),
  notes           text,
  created_by      uuid,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, product_id, version),
  unique (id, organization_id)
);
create unique index mfg_routings_one_active on mfg_routings (organization_id, product_id) where status = 'active';

create table mfg_routing_steps (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  routing_id       uuid not null,
  step_key         text not null check (step_key ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name             text not null check (length(name) between 1 and 200),
  operation_id     uuid not null,
  work_center_id   uuid,
  department       text not null check (department in
                     ('cutting','sewing','washing','printing','embroidery','finishing','packing','other')),
  execution_type   text not null default 'in_house' check (execution_type in ('in_house','outsourced')),
  standard_minutes numeric(10,2) not null default 0 check (standard_minutes >= 0),
  qc_gate          boolean not null default false,
  optional         boolean not null default false,
  position         integer not null default 0,
  unique (routing_id, step_key),
  foreign key (routing_id, organization_id) references mfg_routings (id, organization_id) on delete cascade,
  foreign key (operation_id, organization_id) references mfg_operations (id, organization_id),
  foreign key (work_center_id, organization_id) references mfg_work_centers (id, organization_id)
);

create table mfg_routing_links (
  organization_id uuid not null references organizations(id) on delete cascade,
  routing_id      uuid not null,
  from_key        text not null,
  to_key          text not null,
  primary key (routing_id, from_key, to_key),
  check (from_key <> to_key),
  foreign key (routing_id, from_key) references mfg_routing_steps (routing_id, step_key) on delete cascade,
  foreign key (routing_id, to_key) references mfg_routing_steps (routing_id, step_key) on delete cascade
);

-- -----------------------------------------------------------------------------
-- 3. Planning
-- -----------------------------------------------------------------------------
create table mfg_demands (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  number          text not null,
  source          text not null check (source in ('sales_order','replenishment','manual')),
  order_id        uuid references orders(id),
  order_line_id   uuid references order_lines(id),
  variant_id      uuid not null references variants(id),
  quantity        integer not null check (quantity > 0),
  due_date        date,
  priority        text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  status          text not null default 'open' check (status in ('open','fulfilled','cancelled')),
  notes           text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, number),
  unique (id, organization_id),
  check (source <> 'sales_order' or order_line_id is not null)
);
create index mfg_demands_open_idx on mfg_demands (organization_id, variant_id) where status = 'open';
create unique index mfg_demands_one_per_order_line on mfg_demands (organization_id, order_line_id)
  where order_line_id is not null and status <> 'cancelled';

-- -----------------------------------------------------------------------------
-- 4. Production
-- -----------------------------------------------------------------------------
create table mfg_orders (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  number           text not null,
  product_id       uuid not null references products(id),
  status           text not null default 'draft'
                     check (status in ('draft','released','in_progress','completed','cancelled')),
  priority         text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  planned_start    date,
  planned_finish   date,
  notes            text,
  planned_qty      integer not null default 0 check (planned_qty >= 0),
  finished_qty     integer not null default 0 check (finished_qty >= 0),
  -- Frozen at release: later edits to the BOM or routing never change this MO.
  bom_id           uuid,
  routing_id       uuid,
  bom_snapshot     jsonb,
  routing_snapshot jsonb,
  created_by       uuid,
  released_by      uuid,
  released_at      timestamptz,
  started_at       timestamptz,
  completed_by     uuid,
  completed_at     timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, number),
  unique (id, organization_id),
  check (planned_finish is null or planned_start is null or planned_finish >= planned_start),
  check (status in ('draft','cancelled') or (bom_snapshot is not null and routing_snapshot is not null))
);
create index mfg_orders_status_idx on mfg_orders (organization_id, status, created_at desc);

create table mfg_order_lines (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  mo_id           uuid not null,
  variant_id      uuid not null references variants(id),
  planned_qty     integer not null check (planned_qty > 0),
  finished_qty    integer not null default 0 check (finished_qty >= 0),
  unique (mo_id, variant_id),
  unique (id, organization_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id) on delete cascade
);

-- Which demand each MO line serves. Many to many: one MO can serve several
-- demands, and one demand can be split over several MOs.
create table mfg_allocations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  demand_id       uuid not null,
  mo_line_id      uuid not null,
  quantity        integer not null check (quantity > 0),
  fulfilled_qty   integer not null default 0 check (fulfilled_qty >= 0 and fulfilled_qty <= quantity),
  created_at      timestamptz not null default now(),
  unique (demand_id, mo_line_id),
  foreign key (demand_id, organization_id) references mfg_demands (id, organization_id),
  foreign key (mo_line_id, organization_id) references mfg_order_lines (id, organization_id) on delete cascade
);
create index mfg_allocations_line_idx on mfg_allocations (mo_line_id);

-- One job per routing step of a released MO. Quantities are the sum of its
-- closed runs and settlements; status and received_qty are recomputed by the
-- API after every change (packages/domain/src/manufacturing.ts).
create table mfg_jobs (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  mo_id            uuid not null,
  step_key         text not null,
  name             text not null,
  operation_id     uuid,
  work_center_id   uuid,
  department       text not null,
  execution_type   text not null,
  standard_minutes numeric(10,2) not null default 0,
  qc_gate          boolean not null default false,
  optional         boolean not null default false,
  position         integer not null default 0,
  status           text not null default 'waiting'
                     check (status in ('waiting','ready','in_progress','paused','completed','skipped','cancelled')),
  received_qty     integer not null default 0 check (received_qty >= 0),
  good_qty         integer not null default 0 check (good_qty >= 0),
  rework_qty       integer not null default 0 check (rework_qty >= 0),
  scrap_qty        integer not null default 0 check (scrap_qty >= 0),
  hold_qty         integer not null default 0 check (hold_qty >= 0),
  skipped          boolean not null default false,
  started_at       timestamptz,
  completed_at     timestamptz,
  updated_at       timestamptz not null default now(),
  unique (mo_id, step_key),
  unique (id, organization_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id) on delete cascade
);
create index mfg_jobs_floor_idx on mfg_jobs (organization_id, department, status);

create table mfg_job_links (
  organization_id uuid not null references organizations(id) on delete cascade,
  mo_id           uuid not null,
  from_job_id     uuid not null,
  to_job_id       uuid not null,
  primary key (from_job_id, to_job_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id) on delete cascade,
  foreign key (from_job_id, organization_id) references mfg_jobs (id, organization_id) on delete cascade,
  foreign key (to_job_id, organization_id) references mfg_jobs (id, organization_id) on delete cascade
);
create index mfg_job_links_mo_idx on mfg_job_links (mo_id);

-- Each actual run of a job. Never edited once closed: corrections are
-- settlements (rework/hold) or new runs.
create table mfg_job_runs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  job_id          uuid not null,
  mo_id           uuid not null,
  status          text not null default 'open' check (status in ('open','closed')),
  started_at      timestamptz not null default now(),
  ended_at        timestamptz,
  operator_id     uuid references users(id) on delete set null,
  workstation     text,
  good_qty        integer not null default 0 check (good_qty >= 0),
  rework_qty      integer not null default 0 check (rework_qty >= 0),
  scrap_qty       integer not null default 0 check (scrap_qty >= 0),
  hold_qty        integer not null default 0 check (hold_qty >= 0),
  notes           text,
  idempotency_key text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check (status = 'open' or ended_at is not null),
  check (ended_at is null or ended_at >= started_at),
  foreign key (job_id, organization_id) references mfg_jobs (id, organization_id) on delete cascade,
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id) on delete cascade
);
create index mfg_job_runs_job_idx on mfg_job_runs (job_id, started_at desc);
create unique index mfg_job_runs_idempotency on mfg_job_runs (organization_id, idempotency_key)
  where idempotency_key is not null;

-- Rework or held pieces resolved later: to good or to scrap.
create table mfg_job_settlements (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  job_id          uuid not null,
  from_bucket     text not null check (from_bucket in ('rework','hold')),
  to_good         integer not null default 0 check (to_good >= 0),
  to_scrap        integer not null default 0 check (to_scrap >= 0),
  reason          text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  check (to_good + to_scrap > 0),
  foreign key (job_id, organization_id) references mfg_jobs (id, organization_id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- 5. Row-level security and privileges
-- -----------------------------------------------------------------------------
-- Reading needs manufacturing:read. Writing needs one of the listed keys; the
-- API checks the precise one per route.
create or replace function pg_temp.mfg_secure(p_table text, p_write text[]) returns void
language plpgsql as $$
declare
  w text := format('(organization_id = any ((select app_any_perm_orgs(%L::text[]))::uuid[]))', p_write);
begin
  execute format('alter table %I enable row level security', p_table);
  execute format(
    'create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''manufacturing:read''))::uuid[]))',
    p_table || '_read', p_table);
  execute format('create policy %I on %I for insert with check %s', p_table || '_insert', p_table, w);
  execute format('create policy %I on %I for update using %s with check %s', p_table || '_update', p_table, w, w);
  execute format('create policy %I on %I for delete using %s', p_table || '_delete', p_table, w);
  execute format('revoke all on %I from public, anon, authenticated', p_table);
  execute format('grant select, insert, update, delete on %I to ops_app', p_table);
end $$;

select pg_temp.mfg_secure(t, array['manufacturing:plan','manufacturing:approve'])
  from unnest(array['mfg_work_centers','mfg_operations','mfg_materials','mfg_boms','mfg_bom_lines',
                    'mfg_routings','mfg_routing_steps','mfg_routing_links','mfg_demands']) as t;

-- Shop-floor work updates job quantities, MO status (in progress) and the
-- MO's counters, so execute writes these too.
select pg_temp.mfg_secure(t, array['manufacturing:plan','manufacturing:approve','manufacturing:execute'])
  from unnest(array['mfg_sequences','mfg_orders','mfg_order_lines','mfg_allocations','mfg_jobs',
                    'mfg_job_links','mfg_job_runs','mfg_job_settlements']) as t;

-- -----------------------------------------------------------------------------
-- 6. Who recorded a run: the display name only, for people who can read
--    manufacturing (as app_member_name does for orders). Nothing else about
--    the person leaves the users table.
-- -----------------------------------------------------------------------------
create or replace function app_mfg_member_name(p_org uuid, p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(u.full_name), ''), split_part(u.email, '@', 1))
    from users u
    join memberships m on m.user_id = u.id and m.organization_id = p_org
   where u.id = p_user
     and (app_is_privileged_context() or p_org = any (app_perm_orgs('manufacturing:read')));
$$;

revoke all on function app_mfg_member_name(uuid, uuid) from public, anon, authenticated;
grant execute on function app_mfg_member_name(uuid, uuid) to ops_app;
