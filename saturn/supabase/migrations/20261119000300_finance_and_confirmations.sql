-- =============================================================================
-- Money (costs, real profit) and COD confirmation attribution.
-- Bosla comparison, batch 1: audit/07-bosla-comparison.md.
-- Costs are sensitive: reading and writing them needs reports:finance
-- (owner and finance only), so support or warehouse staff never see them.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Product unit costs, effective-dated ("counts from now; older orders keep
--    the cost they had"): the cost is snapshotted onto each order line.
-- -----------------------------------------------------------------------------
create table variant_costs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null references variants(id) on delete cascade,
  unit_cost_minor integer not null check (unit_cost_minor >= 0),
  currency        text not null default 'EGP',
  effective_from  timestamptz not null default now(),
  created_by      uuid references users(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index variant_costs_lookup_idx
  on variant_costs (organization_id, variant_id, effective_from desc);

alter table order_lines add column unit_cost_minor integer
  check (unit_cost_minor is null or unit_cost_minor >= 0);

-- -----------------------------------------------------------------------------
-- 2. Monthly business costs (salaries, rent, ads, packaging, ...).
-- -----------------------------------------------------------------------------
create table business_costs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  period_month    date not null check (extract(day from period_month) = 1),
  category        text not null check (category in
                  ('salaries','rent','ads','packaging','return_shipping',
                   'courier_fee','cod_fee','software','other')),
  amount_minor    integer not null check (amount_minor >= 0),
  currency        text not null default 'EGP',
  note            text,
  created_by      uuid references users(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index business_costs_period_idx on business_costs (organization_id, period_month);

-- -----------------------------------------------------------------------------
-- 3. Cash: when a COD payment was actually collected (set when the courier's
--    settlement line is matched to the order).
-- -----------------------------------------------------------------------------
alter table payments add column collected_at timestamptz;

-- -----------------------------------------------------------------------------
-- 4. COD confirmation attribution: who confirmed, how, and resend tracking.
-- -----------------------------------------------------------------------------
alter table cod_tasks
  add column confirmed_by  uuid references users(id) on delete set null,
  add column source        text check (source in ('customer_reply','agent')),
  add column sends         integer not null default 0,
  add column first_sent_at timestamptz,
  add column last_sent_at  timestamptz;
alter table cod_attempts add column actor_id uuid references users(id) on delete set null;

-- -----------------------------------------------------------------------------
-- 5. Row-level security and privileges for the new tables.
-- -----------------------------------------------------------------------------
alter table variant_costs  enable row level security;
alter table business_costs enable row level security;

create policy variant_costs_read on variant_costs for select
  using (app_has_perm(organization_id, 'reports:finance'));
create policy variant_costs_write on variant_costs for insert
  with check (app_has_perm(organization_id, 'reports:finance'));

create policy business_costs_read on business_costs for select
  using (app_has_perm(organization_id, 'reports:finance'));
create policy business_costs_insert on business_costs for insert
  with check (app_has_perm(organization_id, 'reports:finance'));
create policy business_costs_update on business_costs for update
  using (app_has_perm(organization_id, 'reports:finance'))
  with check (app_has_perm(organization_id, 'reports:finance'));
create policy business_costs_delete on business_costs for delete
  using (app_has_perm(organization_id, 'reports:finance'));

revoke all on variant_costs, business_costs from public, anon, authenticated;
grant select, insert, update, delete on variant_costs, business_costs to ops_app;
-- Unit costs are a history: never edited in place, a new row supersedes.
revoke update, delete on variant_costs from ops_app;
