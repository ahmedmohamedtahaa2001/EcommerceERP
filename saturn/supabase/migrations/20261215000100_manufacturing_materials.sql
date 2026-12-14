-- =============================================================================
-- Manufacturing, Phase 2: materials in SATURN's inventory, fabric rolls, and
-- issuing materials to manufacturing orders.
-- Spec: docs/plans/2026-12-14-manufacturing.md (section 4, Phase 2).
--
-- Owner decision: material stock lives in the existing inventory (locations,
-- bins, stock ledger, purchasing, receiving, counts). Each material is an
-- inventory item: a product with kind = 'material' and one variant whose SKU
-- starts with "MAT-". Such an item is NEVER part of the Shopify store:
--   * it can never be linked to a Shopify product or variant (trigger below),
--     so a Shopify product with the same SKU can't take it over;
--   * its stock can never be at a Shopify location (trigger below), so no
--     person's stock change for it is ever queued for Shopify;
--   * the product push skips it before any call (product-sync.ts, tested);
--   * its kind can't be changed, and no other product can become a material.
--
-- Nothing in this file changes how existing (store) products, variants or
-- stock behave: the new policies below are additional and match only
-- material items.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Material items in the catalog
-- -----------------------------------------------------------------------------
-- Product kinds in use: simple, bundle (catalog), material (manufacturing).
-- NOT VALID: enforced for new and changed rows; existing rows are not
-- re-checked (live data has only the two catalog kinds today).
alter table products drop constraint if exists products_kind_check;
alter table products add constraint products_kind_check
  check (kind in ('simple', 'bundle', 'material')) not valid;

-- True when the product / variant is a material item. Security definer so
-- policies and triggers can ask without depending on the caller's catalog
-- access; it returns only a boolean.
create or replace function app_mfg_is_material_product(p_product uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from products where id = p_product and kind = 'material');
$$;

create or replace function app_mfg_is_material_variant(p_variant uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from variants v join products p on p.id = v.product_id
                  where v.id = p_variant and p.kind = 'material');
$$;

revoke all on function app_mfg_is_material_product(uuid) from public, anon, authenticated;
revoke all on function app_mfg_is_material_variant(uuid) from public, anon, authenticated;
grant execute on function app_mfg_is_material_product(uuid) to ops_app;
grant execute on function app_mfg_is_material_variant(uuid) to ops_app;

-- A product never becomes, or stops being, a material.
create or replace function trg_mfg_product_kind_fixed() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.kind is distinct from old.kind and (new.kind = 'material' or old.kind = 'material') then
    raise exception 'A material item stays a material item (product %).', old.id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists mfg_product_kind_fixed on products;
create trigger mfg_product_kind_fixed before update of kind on products
  for each row execute function trg_mfg_product_kind_fixed();

-- Material variants use the reserved "MAT-" SKU prefix, and people may not
-- give it to store products.
create or replace function trg_mfg_material_sku() returns trigger
language plpgsql set search_path = public as $$
declare
  is_material boolean := app_mfg_is_material_product(new.product_id);
begin
  if is_material and upper(new.sku) not like 'MAT-%' then
    raise exception 'A material item''s SKU starts with MAT- (got %).', new.sku using errcode = 'check_violation';
  end if;
  -- Only a person is stopped: a Shopify import (no session user) must never
  -- fail, so an order naming such a SKU is still brought in.
  if not is_material and upper(new.sku) like 'MAT-%' and app_session_user() is not null then
    raise exception 'SKUs starting with MAT- are kept for materials (got %).', new.sku using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists mfg_material_sku on variants;
create trigger mfg_material_sku before insert or update of sku, product_id on variants
  for each row execute function trg_mfg_material_sku();

-- -----------------------------------------------------------------------------
-- 2. Shopify never sees a material
-- -----------------------------------------------------------------------------
create or replace function trg_mfg_no_shopify_product_link() returns trigger
language plpgsql set search_path = public as $$
begin
  if app_mfg_is_material_product(new.product_id) then
    raise exception 'Material items are never linked to Shopify (product %).', new.product_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists mfg_no_shopify_product_link on shopify_product_links;
create trigger mfg_no_shopify_product_link before insert or update on shopify_product_links
  for each row execute function trg_mfg_no_shopify_product_link();

create or replace function trg_mfg_no_shopify_variant_link() returns trigger
language plpgsql set search_path = public as $$
begin
  if app_mfg_is_material_variant(new.variant_id) then
    raise exception 'Material items are never linked to Shopify (variant %).', new.variant_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists mfg_no_shopify_variant_link on shopify_variant_links;
create trigger mfg_no_shopify_variant_link before insert or update on shopify_variant_links
  for each row execute function trg_mfg_no_shopify_variant_link();

-- Material stock is never at a Shopify location. Runs before the queue
-- trigger (an AFTER trigger), so a refused movement queues nothing.
create or replace function trg_mfg_material_not_at_shopify() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.location_id is not null
     and app_mfg_is_material_variant(new.variant_id)
     and exists (select 1 from locations l where l.id = new.location_id and l.code like 'SHOPIFY-%') then
    raise exception 'Material stock can''t be kept at a Shopify location.' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists mfg_material_not_at_shopify on stock_movements;
create trigger mfg_material_not_at_shopify before insert on stock_movements
  for each row execute function trg_mfg_material_not_at_shopify();

-- -----------------------------------------------------------------------------
-- 3. Permission: issue and return materials
-- -----------------------------------------------------------------------------
insert into permissions (key, module, description) values
  ('manufacturing:materials', 'manufacturing', 'Receive fabric rolls and issue or return materials for manufacturing orders')
on conflict (key) do nothing;

-- Store keepers issue materials, so the warehouse roles can see manufacturing.
insert into role_permissions (organization_id, role_id, permission_key)
select r.organization_id, r.id, k.key
  from roles r
  join lateral unnest(case r.name
         when 'owner' then array['manufacturing:materials']
         when 'manager' then array['manufacturing:materials']
         when 'warehouse_supervisor' then array['manufacturing:materials']
         when 'warehouse' then array['manufacturing:read','manufacturing:materials']
         when 'production_manager' then array['manufacturing:materials']
         when 'production_supervisor' then array['manufacturing:materials']
         else array[]::text[]
       end) as k(key) on true
 where r.is_system
on conflict do nothing;

-- New businesses (latest version: 20261214000100, plus the grants above).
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
        'manufacturing:read','manufacturing:plan','manufacturing:approve','manufacturing:execute',
        'manufacturing:materials']
      when 'warehouse_supervisor' then array['shipments:read','catalog:read','warehouses:read','warehouses:manage',
        'inventory:read','inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
        'inventory:approve','inventory:transfer','inventory:receive_transfer','inventory:export',
        'orders:read','shipments:manage','purchasing:read','purchasing:manage','reports:read',
        'manufacturing:read','manufacturing:materials']
      when 'warehouse' then array['shipments:read','catalog:read','warehouses:read','inventory:read',
        'inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
        'inventory:transfer','inventory:receive_transfer','orders:read','shipments:manage',
        'manufacturing:read','manufacturing:materials']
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
        'manufacturing:execute','manufacturing:materials','catalog:read','warehouses:read','inventory:read',
        'orders:read','reports:read']
      when 'production_supervisor' then array['manufacturing:read','manufacturing:execute','manufacturing:materials',
        'catalog:read','warehouses:read','inventory:read']
      when 'production_operator' then array['manufacturing:read','manufacturing:execute','catalog:read']
    end) as k;
  end loop;
end $$;

revoke execute on function seed_org_roles(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. Extra policies, for material items only
-- -----------------------------------------------------------------------------
-- Planners create and rename material items (not store products).
create policy products_mfg_material_insert on products for insert
  with check (kind = 'material'
              and organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[]));
create policy products_mfg_material_update on products for update
  using (kind = 'material' and organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[]))
  with check (kind = 'material' and organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[]));
create policy variants_mfg_material_insert on variants for insert
  with check (organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[])
              and app_mfg_is_material_product(product_id));
create policy variants_mfg_material_update on variants for update
  using (organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[])
         and app_mfg_is_material_product(product_id))
  with check (organization_id = any ((select app_perm_orgs('manufacturing:plan'))::uuid[])
              and app_mfg_is_material_product(product_id));

-- Material stock moves (issue, return, roll receipt) by people with
-- manufacturing:materials, at the locations they work at (same location
-- rule as every other stock write).
create policy stock_movements_mfg_material_insert on stock_movements for insert
  with check (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
              and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
                   or (organization_id = any ((select app_member_orgs())::uuid[])
                       and location_id = any ((select app_my_locations())::uuid[])))
              and app_mfg_is_material_variant(variant_id));
create policy stock_balances_mfg_material_insert on stock_balances for insert
  with check (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
              and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
                   or (organization_id = any ((select app_member_orgs())::uuid[])
                       and location_id = any ((select app_my_locations())::uuid[])))
              and app_mfg_is_material_variant(variant_id));
create policy stock_balances_mfg_material_update on stock_balances for update
  using (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
         and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
              or (organization_id = any ((select app_member_orgs())::uuid[])
                  and location_id = any ((select app_my_locations())::uuid[])))
         and app_mfg_is_material_variant(variant_id))
  with check (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
              and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
                   or (organization_id = any ((select app_member_orgs())::uuid[])
                       and location_id = any ((select app_my_locations())::uuid[])))
              and app_mfg_is_material_variant(variant_id));
-- Locking and reading the balance of a material at a location the person
-- works at (needed to check availability before an issue).
create policy stock_balances_mfg_material_read on stock_balances for select
  using (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
         and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
              or (organization_id = any ((select app_member_orgs())::uuid[])
                  and location_id = any ((select app_my_locations())::uuid[])))
         and app_mfg_is_material_variant(variant_id));
create policy stock_movements_mfg_material_read on stock_movements for select
  using (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[])
         and ((organization_id = any ((select app_all_location_orgs())::uuid[]))
              or (organization_id = any ((select app_member_orgs())::uuid[])
                  and location_id = any ((select app_my_locations())::uuid[])))
         and app_mfg_is_material_variant(variant_id));

-- -----------------------------------------------------------------------------
-- 5. Materials as inventory items; fabric rolls; issues to orders
-- -----------------------------------------------------------------------------
-- Stock is kept in whole base units: m -> cm, kg -> g, liter -> ml; the
-- other units as they are. stock_factor = base units per material unit.
alter table mfg_materials
  add column product_id   uuid,
  add column variant_id   uuid,
  add column stock_factor integer not null default 1 check (stock_factor in (1, 100, 1000)),
  add column tracks_rolls boolean not null default false;
alter table mfg_materials
  add constraint mfg_materials_variant_unique unique (variant_id),
  add constraint mfg_materials_product_fk foreign key (product_id) references products(id),
  add constraint mfg_materials_variant_fk foreign key (variant_id) references variants(id),
  add constraint mfg_materials_item_both check ((product_id is null) = (variant_id is null));

-- A fabric roll: one physical roll, part of its material's stock at one
-- location. Its balance is the sum of its movements (mfg_roll_movements).
create table mfg_fabric_rolls (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  material_id      uuid not null,
  roll_code        text not null check (length(roll_code) between 1 and 60),
  supplier_ref     text check (length(supplier_ref) <= 100),
  lot              text check (length(lot) <= 60),
  dye_lot          text check (length(dye_lot) <= 60),
  shade            text check (length(shade) <= 40),
  width_cm         numeric(7,2) check (width_cm > 0),
  gsm              integer check (gsm > 0),
  grade            text check (length(grade) <= 20),
  location_id      uuid not null references locations(id),
  received_qty     integer not null check (received_qty > 0),
  balance          integer not null check (balance >= 0),
  status           text not null default 'available' check (status in ('available','quarantined','finished')),
  notes            text,
  received_by      uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, roll_code),
  unique (id, organization_id),
  foreign key (material_id, organization_id) references mfg_materials (id, organization_id)
);
create index mfg_fabric_rolls_material on mfg_fabric_rolls (organization_id, material_id, status);

-- What was issued to (or returned from) a manufacturing order. Each row has
-- its one stock movement; the idempotency key makes a retry record once.
create table mfg_material_issues (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  mo_id             uuid not null,
  material_id       uuid not null,
  roll_id           uuid,
  location_id       uuid not null references locations(id),
  kind              text not null check (kind in ('issue','return')),
  quantity          integer not null check (quantity > 0),
  stock_movement_id uuid not null references stock_movements(id),
  idempotency_key   text not null check (length(idempotency_key) between 8 and 100),
  notes             text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  unique (organization_id, idempotency_key),
  foreign key (mo_id, organization_id) references mfg_orders (id, organization_id),
  foreign key (material_id, organization_id) references mfg_materials (id, organization_id),
  foreign key (roll_id, organization_id) references mfg_fabric_rolls (id, organization_id)
);
create index mfg_material_issues_mo on mfg_material_issues (organization_id, mo_id);

-- Roll ledger: receipt, issue, return, adjustment.
create table mfg_roll_movements (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  roll_id           uuid not null,
  kind              text not null check (kind in ('receipt','issue','return','adjust')),
  delta             integer not null check (delta <> 0),
  issue_id          uuid references mfg_material_issues(id),
  stock_movement_id uuid not null references stock_movements(id),
  reason            text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  foreign key (roll_id, organization_id) references mfg_fabric_rolls (id, organization_id)
);
create index mfg_roll_movements_roll on mfg_roll_movements (organization_id, roll_id, created_at);

do $$
declare t text;
begin
  foreach t in array array['mfg_fabric_rolls','mfg_material_issues','mfg_roll_movements'] loop
    execute format('alter table %I enable row level security', t);
    execute format(
      'create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''manufacturing:read''))::uuid[]))',
      t || '_read', t);
    execute format(
      'create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''manufacturing:materials''))::uuid[]))',
      t || '_insert', t);
    execute format(
      'create policy %I on %I for update using (organization_id = any ((select app_perm_orgs(''manufacturing:materials''))::uuid[])) with check (organization_id = any ((select app_perm_orgs(''manufacturing:materials''))::uuid[]))',
      t || '_update', t);
    execute format('revoke all on %I from public, anon, authenticated', t);
    execute format('grant select, insert, update on %I to ops_app', t);
  end loop;
end $$;

-- Store keepers (manufacturing:materials) read materials and orders to issue
-- against them; they already have manufacturing:read for that. Issuing also
-- touches the MO's updated_at, so they may update mfg_orders.
create policy mfg_orders_materials_update on mfg_orders for update
  using (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('manufacturing:materials'))::uuid[]));
