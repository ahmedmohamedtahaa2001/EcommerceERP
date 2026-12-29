-- What a person found when a returned parcel was opened, per order line and
-- quantity. Only "sellable" units go back to stock. Rows are never changed:
-- units first marked "needs repair" are decided later by a new row.
-- Design: docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md §8

set local lock_timeout = '5s';

-- 'refused': the customer never took the parcel, and it came back.
alter table returns add column if not exists kind text not null default 'customer';
alter table returns drop constraint if exists returns_kind_check;
alter table returns add constraint returns_kind_check check (kind in ('customer', 'refused'));

create table if not exists return_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  return_id uuid not null references returns(id) on delete cascade,
  order_line_id uuid not null,
  outcome text not null check (outcome in ('sellable', 'damaged', 'needs_repair', 'rejected')),
  quantity integer not null check (quantity > 0),
  -- A second decision, about units that had needed repair.
  after_repair boolean not null default false,
  location_id uuid references locations(id),
  note text,
  inspected_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint return_inspections_location_check check (outcome <> 'sellable' or location_id is not null),
  constraint return_inspections_repair_check check (not (after_repair and outcome = 'needs_repair'))
);
create index if not exists return_inspections_return_idx on return_inspections (organization_id, return_id);

alter table return_inspections enable row level security;
drop policy if exists return_inspections_read on return_inspections;
create policy return_inspections_read on return_inspections for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists return_inspections_insert on return_inspections;
create policy return_inspections_insert on return_inspections for insert
  with check (organization_id = any ((select app_any_perm_orgs(array['orders:update', 'inventory:receive']))::uuid[]));
revoke all on return_inspections from public, anon, authenticated;
grant select, insert on return_inspections to ops_app;
