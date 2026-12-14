-- =============================================================================
-- Manufacturing, Phase 2b: cutting. Markers, lays, which rolls each lay used,
-- remnants back to the store, and the bundles a lay produces.
-- Spec: docs/plans/2026-12-14-manufacturing.md (Phase 2b).
--
-- Fabric reaches a lay only after it was issued to the order (phase 2a), so
-- cutting consumes what the order already holds; only a remnant goes back to
-- the store, as a child roll and a stock movement (same rules as a return).
-- Nothing here touches Shopify.
-- =============================================================================

-- A remnant is a new roll cut from a parent roll.
alter table mfg_fabric_rolls add column parent_roll_id uuid;
alter table mfg_fabric_rolls
  add constraint mfg_fabric_rolls_parent_fk foreign key (parent_roll_id, organization_id)
  references mfg_fabric_rolls (id, organization_id);

-- A marker: one cutting layout for a product on a fabric. Each ply yields
-- `ratios` pieces per variant and takes `ply_length` (stock units, cm).
create table mfg_markers (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  code             text not null check (length(code) between 1 and 60),
  name             text not null check (length(name) between 1 and 200),
  product_id       uuid not null references products(id),
  material_id      uuid not null,
  ply_length       integer not null check (ply_length > 0),
  width_cm         numeric(7,2) check (width_cm > 0),
  efficiency_pct   numeric(5,2) check (efficiency_pct > 0 and efficiency_pct <= 100),
  ratios           jsonb not null check (jsonb_typeof(ratios) = 'array' and jsonb_array_length(ratios) > 0),
  notes            text,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  foreign key (material_id, organization_id) references mfg_materials (id, organization_id)
);

-- A lay: plies of one marker spread and cut for an order. The marker's
-- length and ratios are copied, so editing the marker later changes nothing.
create table mfg_cutting_lays (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  mo_id            uuid not null,
  number           text not null,
  marker_id        uuid,
  material_id      uuid not null,
  ply_length       integer not null check (ply_length > 0),
  ratios           jsonb not null,
  planned_plies    integer not null check (planned_plies > 0),
  bundle_size      integer not null default 20 check (bundle_size between 1 and 1000),
  status           text not null default 'planned' check (status in ('planned','cut','cancelled')),
  cut_plies        integer check (cut_plies > 0),
  pieces           integer check (pieces >= 0),
  notes            text,
  created_by       uuid,
  cut_by           uuid,
  cut_at           timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, number),
  unique (id, organization_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id),
  foreign key (marker_id, organization_id) references mfg_markers (id, organization_id),
  foreign key (material_id, organization_id) references mfg_materials (id, organization_id),
  check (status <> 'cut' or (cut_plies is not null and pieces is not null and cut_at is not null))
);
create index mfg_cutting_lays_mo on mfg_cutting_lays (organization_id, mo_id);

-- Each roll used on a cut lay (stock units): plies × ply length cut, the end
-- bit lost, and the remnant sent back to the store as a child roll.
create table mfg_cutting_roll_allocations (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  lay_id           uuid not null,
  roll_id          uuid not null,
  plies            integer not null check (plies > 0),
  used             integer not null check (used > 0),
  end_bit          integer not null default 0 check (end_bit >= 0),
  remnant          integer not null default 0 check (remnant >= 0),
  remnant_roll_id  uuid,
  created_at       timestamptz not null default now(),
  unique (lay_id, roll_id),
  foreign key (lay_id, organization_id) references mfg_cutting_lays (id, organization_id),
  foreign key (roll_id, organization_id) references mfg_fabric_rolls (id, organization_id),
  foreign key (remnant_roll_id, organization_id) references mfg_fabric_rolls (id, organization_id)
);
create index mfg_cutting_roll_allocations_roll on mfg_cutting_roll_allocations (organization_id, roll_id);

-- Bundles: cut pieces of one variant from one roll (one shade), tied together
-- and tracked through the floor (phase 3 moves them).
create table mfg_bundles (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  code             text not null,
  mo_id            uuid not null,
  lay_id           uuid not null,
  variant_id       uuid not null references variants(id),
  roll_id          uuid,
  dye_lot          text,
  shade            text,
  quantity         integer not null check (quantity > 0),
  status           text not null default 'cut' check (status in ('cut','in_progress','done','cancelled')),
  created_at       timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id),
  foreign key (lay_id, organization_id) references mfg_cutting_lays (id, organization_id),
  foreign key (roll_id, organization_id) references mfg_fabric_rolls (id, organization_id)
);
create index mfg_bundles_lay on mfg_bundles (organization_id, lay_id);
create index mfg_bundles_mo on mfg_bundles (organization_id, mo_id);

-- Row-level security: read with manufacturing:read. Markers are planning
-- data; lays are planned by planners and cut by the cutting room (execute).
do $$
declare
  t text;
  keys text[];
begin
  foreach t in array array['mfg_markers','mfg_cutting_lays','mfg_cutting_roll_allocations','mfg_bundles'] loop
    keys := case when t = 'mfg_markers' then array['manufacturing:plan','manufacturing:approve']
                 else array['manufacturing:plan','manufacturing:approve','manufacturing:execute'] end;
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
