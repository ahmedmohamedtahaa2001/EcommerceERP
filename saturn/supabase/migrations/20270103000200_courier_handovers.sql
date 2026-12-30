-- Courier handover with proof: one sheet per courier and pickup. Every parcel
-- is scanned onto it, the person who takes them is named, and a closed sheet
-- is never edited; a wrong one is voided with a reason. Additive.
-- A sheet says what left our hands. It never marks an order as shipped: the
-- courier's own scan does that.
-- Design: madar-rea/modules/warehouse/saturn-design.md

set local lock_timeout = '5s';

create table if not exists warehouse_handovers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  -- Set by the first parcel; every other parcel must be the same courier's.
  carrier text,
  status text not null default 'open' check (status in ('open', 'closed', 'void')),
  opened_by uuid references users(id) on delete set null,
  opened_at timestamptz not null default now(),
  closed_by uuid references users(id) on delete set null,
  closed_at timestamptz,
  parcel_count integer,
  -- The courier's person who took the parcels, and a photo of the signed sheet.
  receiver_name text,
  proof_photo text,
  voided_by uuid references users(id) on delete set null,
  voided_at timestamptz,
  void_reason text,
  constraint warehouse_handovers_closed_check
    check (status <> 'closed' or (closed_at is not null and receiver_name is not null and parcel_count > 0)),
  constraint warehouse_handovers_void_check check (status <> 'void' or void_reason is not null)
);
create index if not exists warehouse_handovers_recent_idx on warehouse_handovers (organization_id, opened_at desc);

create table if not exists warehouse_handover_parcels (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  handover_id uuid not null references warehouse_handovers(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  shipment_id uuid not null references shipments(id) on delete cascade,
  tracking_number text not null,
  scanned_by uuid references users(id) on delete set null,
  scanned_at timestamptz not null default now(),
  -- Taken off an open sheet, or the sheet was voided.
  removed_at timestamptz,
  removed_by uuid references users(id) on delete set null
);
-- A parcel is on one sheet at a time, whoever scans it and when.
create unique index if not exists warehouse_handover_parcels_once
  on warehouse_handover_parcels (organization_id, shipment_id) where removed_at is null;
create index if not exists warehouse_handover_parcels_sheet_idx on warehouse_handover_parcels (handover_id);

create table if not exists warehouse_handover_refusals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  handover_id uuid not null references warehouse_handovers(id) on delete cascade,
  code text not null,
  result text not null,
  scanned_by uuid references users(id) on delete set null,
  scanned_at timestamptz not null default now()
);
create index if not exists warehouse_handover_refusals_sheet_idx on warehouse_handover_refusals (handover_id);

do $$
declare t text;
begin
  foreach t in array array['warehouse_handovers', 'warehouse_handover_parcels', 'warehouse_handover_refusals'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_any_perm_orgs(array[''inventory:read'', ''orders:read'']))::uuid[]))', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''shipments:manage''))::uuid[]))', t || '_insert', t);
    execute format('drop policy if exists %I on %I', t || '_update', t);
    execute format('create policy %I on %I for update using (organization_id = any ((select app_perm_orgs(''shipments:manage''))::uuid[])) with check (organization_id = any ((select app_perm_orgs(''shipments:manage''))::uuid[]))', t || '_update', t);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select, insert, update on %I to ops_app', t);
  end loop;
end $$;
revoke update on warehouse_handover_refusals from ops_app;
