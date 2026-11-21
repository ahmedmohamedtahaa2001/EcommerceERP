-- =============================================================================
-- Operix ERP: clean schema with role-based access control.
-- Replaces every object in the public schema. Live data is backed up first
-- (scratchpad backup, see docs/design/rbac-erp-schema.md).
-- Design: docs/design/rbac-erp-schema.md
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. DROP EVERYTHING IN public (auth schema is untouched)
-- -----------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select viewname from pg_views where schemaname = 'public' loop
    execute format('drop view if exists public.%I cascade', r.viewname);
  end loop;
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('drop table if exists public.%I cascade', r.tablename);
  end loop;
  for r in select oid::regprocedure as f from pg_proc where pronamespace = 'public'::regnamespace loop
    execute 'drop function if exists ' || r.f || ' cascade';
  end loop;
  for r in select typname from pg_type where typnamespace = 'public'::regnamespace and typtype = 'e' loop
    execute format('drop type if exists public.%I cascade', r.typname);
  end loop;
end $$;

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. ORGANIZATIONS, PERMISSIONS, ROLES, USERS
-- -----------------------------------------------------------------------------
create table organizations (
  id                   uuid primary key default gen_random_uuid(),
  slug                 text not null unique,
  name                 text not null,
  country_code         char(2) not null default 'EG',
  currency             char(3) not null default 'EGP',
  timezone             text not null default 'Africa/Cairo',
  allow_negative_stock boolean not null default false,
  created_at           timestamptz not null default now()
);

create table permissions (
  key         text primary key,
  module      text not null,
  description text not null
);

create table roles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name            text not null,
  display_name_ar text not null,
  display_name_en text not null,
  all_locations   boolean not null default false,
  is_system       boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (organization_id, name),
  unique (id, organization_id)
);

create table role_permissions (
  organization_id uuid not null,
  role_id         uuid not null,
  permission_key  text not null references permissions(key),
  primary key (role_id, permission_key),
  foreign key (role_id, organization_id) references roles(id, organization_id) on delete cascade
);

create table users (
  id              uuid primary key references auth.users(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  role_id         uuid not null,
  full_name       text not null,
  job_title       text,
  phone_e164      text,
  locale          text not null default 'ar' check (locale in ('ar','en')),
  active          boolean not null default true,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (role_id, organization_id) references roles(id, organization_id)
);

-- -----------------------------------------------------------------------------
-- 2. CATALOG
-- -----------------------------------------------------------------------------
create table categories (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  parent_id       uuid,
  name_ar         text not null,
  name_en         text not null,
  unique (id, organization_id),
  foreign key (parent_id, organization_id) references categories(id, organization_id)
);

create table products (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  category_id     uuid,
  kind            text not null default 'simple' check (kind in ('simple','bundle')),
  name_ar         text not null,
  name_en         text not null,
  description_ar  text,
  description_en  text,
  brand           text,
  status          text not null default 'draft' check (status in ('draft','active','archived')),
  is_hazardous    boolean not null default false,
  created_by      uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (category_id, organization_id) references categories(id, organization_id)
);

create table variants (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  product_id      uuid not null,
  sku             text not null,
  barcode         text,
  attributes      jsonb not null default '{}',
  price_minor     integer check (price_minor is null or price_minor >= 0),
  currency        char(3) not null default 'EGP',
  weight_grams    integer check (weight_grams is null or weight_grams >= 0),
  status          text not null default 'active' check (status in ('active','archived')),
  created_at      timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, sku),
  unique (organization_id, barcode),
  foreign key (product_id, organization_id) references products(id, organization_id) on delete cascade
);

create table bundle_components (
  organization_id      uuid not null,
  bundle_variant_id    uuid not null,
  component_variant_id uuid not null,
  quantity             integer not null check (quantity > 0),
  primary key (bundle_variant_id, component_variant_id),
  foreign key (bundle_variant_id, organization_id)    references variants(id, organization_id) on delete cascade,
  foreign key (component_variant_id, organization_id) references variants(id, organization_id),
  check (bundle_variant_id <> component_variant_id)
);

-- -----------------------------------------------------------------------------
-- 3. LOCATIONS AND BINS
-- -----------------------------------------------------------------------------
create table locations (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  type              text not null check (type in ('warehouse','3pl','shop','transit')),
  code              text not null,
  name              text not null,
  governorate_code  text,
  address           jsonb not null default '{}',
  capacity_units    integer check (capacity_units is null or capacity_units >= 0),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id)
);

create table bins (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  location_id     uuid not null,
  zone            text,
  code            text not null,
  capacity_units  integer check (capacity_units is null or capacity_units >= 0),
  unique (location_id, code),
  unique (id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id) on delete cascade
);

-- Locations a user may act on. Ignored for roles with all_locations.
create table user_locations (
  organization_id uuid not null,
  user_id         uuid not null,
  location_id     uuid not null,
  granted_by      uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  primary key (user_id, location_id),
  foreign key (user_id, organization_id)     references users(id, organization_id) on delete cascade,
  foreign key (location_id, organization_id) references locations(id, organization_id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- 4. STOCK LEDGER, TRANSFERS, RESERVATIONS
-- -----------------------------------------------------------------------------
create type stock_bucket as enum ('on_hand','reserved','quarantined','damaged','in_transit');

create table stock_movements (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null,
  location_id     uuid not null,
  bin_id          uuid,
  bucket          stock_bucket not null,
  delta           integer not null check (delta <> 0),
  reason          text not null,
  reference_type  text,
  reference_id    uuid,
  actor_user_id   uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id),
  foreign key (bin_id, organization_id)      references bins(id, organization_id)
);

create table stock_balances (
  organization_id uuid not null,
  variant_id      uuid not null,
  location_id     uuid not null,
  bucket          stock_bucket not null,
  quantity        integer not null default 0,
  updated_at      timestamptz not null default now(),
  primary key (variant_id, location_id, bucket),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

create table stock_transfers (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  reference        text not null,
  from_location_id uuid not null,
  to_location_id   uuid not null,
  status           text not null default 'draft'
                   check (status in ('draft','in_transit','received','partially_received','cancelled')),
  created_by       uuid not null references auth.users(id),
  dispatched_by    uuid references auth.users(id),
  dispatched_at    timestamptz,
  received_by      uuid references auth.users(id),
  received_at      timestamptz,
  notes            text,
  created_at       timestamptz not null default now(),
  unique (organization_id, reference),
  unique (id, organization_id),
  foreign key (from_location_id, organization_id) references locations(id, organization_id),
  foreign key (to_location_id, organization_id)   references locations(id, organization_id),
  check (from_location_id <> to_location_id),
  check (received_by is null or received_by <> dispatched_by)
);

create table stock_transfer_lines (
  organization_id   uuid not null,
  transfer_id       uuid not null,
  variant_id        uuid not null,
  quantity_sent     integer not null check (quantity_sent > 0),
  quantity_received integer not null default 0 check (quantity_received >= 0),
  quantity_damaged  integer not null default 0 check (quantity_damaged >= 0),
  primary key (transfer_id, variant_id),
  foreign key (transfer_id, organization_id) references stock_transfers(id, organization_id) on delete cascade,
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  check (quantity_received + quantity_damaged <= quantity_sent)
);

create table stock_reservations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null,
  location_id     uuid not null,
  order_item_id   uuid not null,
  quantity        integer not null check (quantity > 0),
  status          text not null default 'active' check (status in ('active','released','consumed')),
  created_at      timestamptz not null default now(),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

-- -----------------------------------------------------------------------------
-- 5. CUSTOMERS
-- -----------------------------------------------------------------------------
create table customers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  phone_e164      text not null,
  phone_raw       text,
  full_name       text,
  email           text,
  tags            text[] not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, phone_e164),
  unique (id, organization_id)
);

create table addresses (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  customer_id      uuid not null,
  line1            text not null,
  line2            text,
  city             text,
  governorate_code text,
  raw_governorate  text,
  created_at       timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (customer_id, organization_id) references customers(id, organization_id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- 6. ORDERS
-- -----------------------------------------------------------------------------
create table order_number_counters (
  organization_id uuid primary key references organizations(id) on delete cascade,
  next_number     integer not null default 10001
);

create table orders (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  order_number      text not null,
  customer_id       uuid not null,
  location_id       uuid,
  status            text not null default 'pending'
                    check (status in ('pending','validated','on_hold','confirmed',
                                      'label_created','shipped','delivered','returned','cancelled')),
  payment_method    text not null check (payment_method in ('cod','prepaid')),
  ship_to           jsonb not null,
  currency          char(3) not null default 'EGP',
  subtotal_minor    integer not null default 0 check (subtotal_minor >= 0),
  discount_minor    integer not null default 0 check (discount_minor >= 0),
  shipping_minor    integer not null default 0 check (shipping_minor >= 0),
  total_minor       integer not null default 0 check (total_minor >= 0),
  channel           text not null default 'manual',
  external_order_id text,
  idempotency_key   text,
  idempotency_hash  text,
  created_by        uuid references auth.users(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, order_number),
  unique (organization_id, idempotency_key),
  unique (organization_id, channel, external_order_id),
  unique (id, organization_id),
  foreign key (customer_id, organization_id) references customers(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

create table order_items (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  order_id         uuid not null,
  variant_id       uuid not null,
  sku_snapshot     text not null,
  name_snapshot    text not null,
  quantity         integer not null check (quantity > 0),
  unit_price_minor integer not null check (unit_price_minor >= 0),
  unique (id, organization_id),
  foreign key (order_id, organization_id)   references orders(id, organization_id) on delete cascade,
  foreign key (variant_id, organization_id) references variants(id, organization_id)
);

create table order_events (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  order_id         uuid not null,
  event_type       text not null,
  from_status      text,
  to_status        text,
  note             text,
  customer_visible boolean not null default false,
  actor_user_id    uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  foreign key (order_id, organization_id) references orders(id, organization_id) on delete cascade
);

create table payments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  order_id        uuid not null,
  method          text not null check (method in ('cod','prepaid')),
  expected_minor  integer not null check (expected_minor >= 0),
  collected_minor integer not null default 0 check (collected_minor >= 0),
  status          text not null default 'pending'
                  check (status in ('pending','collected','failed','returned','refunded')),
  recorded_by     uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (order_id, organization_id) references orders(id, organization_id) on delete cascade
);

create table refunds (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  payment_id      uuid not null,
  amount_minor    integer not null check (amount_minor > 0),
  reason          text not null,
  status          text not null default 'requested'
                  check (status in ('requested','approved','rejected','paid')),
  requested_by    uuid not null references auth.users(id),
  approved_by     uuid references auth.users(id),
  decided_at      timestamptz,
  created_at      timestamptz not null default now(),
  foreign key (payment_id, organization_id) references payments(id, organization_id),
  check (approved_by is null or approved_by <> requested_by)
);

-- -----------------------------------------------------------------------------
-- 7. AUDIT AND OUTBOX (append-only)
-- -----------------------------------------------------------------------------
create table audit_logs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  actor_user_id   uuid references auth.users(id),
  action          text not null,
  object_type     text not null,
  object_id       uuid,
  before          jsonb,
  after           jsonb,
  request_id      text,
  created_at      timestamptz not null default now()
);

create table outbox_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  event_type      text not null,
  payload         jsonb not null,
  created_at      timestamptz not null default now(),
  dispatched_at   timestamptz
);

-- -----------------------------------------------------------------------------
-- 8. ACCESS HELPERS (security definer, used by RLS)
-- -----------------------------------------------------------------------------
create or replace function app_is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from users u where u.id = auth.uid()
                 and u.organization_id = p_org and u.active);
$$;

create or replace function app_has_perm(p_org uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from users u
    join role_permissions rp on rp.role_id = u.role_id
    where u.id = auth.uid()
      and u.organization_id = p_org
      and u.active
      and rp.permission_key = p_perm
  );
$$;

create or replace function app_can_location(p_org uuid, p_location uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from users u
    join roles r on r.id = u.role_id
    where u.id = auth.uid()
      and u.organization_id = p_org
      and u.active
      and (
        r.all_locations
        or exists (select 1 from user_locations ul
                   where ul.user_id = u.id and ul.location_id = p_location)
      )
  );
$$;

-- -----------------------------------------------------------------------------
-- 9. PERMISSION CATALOGUE AND ROLE TEMPLATES
-- -----------------------------------------------------------------------------
insert into permissions (key, module, description) values
  ('catalog:read','catalog','View products and variants'),
  ('catalog:create','catalog','Create products and variants'),
  ('catalog:update','catalog','Edit products and variants'),
  ('catalog:import','catalog','Bulk import products'),
  ('catalog:export','catalog','Export catalogue'),
  ('warehouses:read','warehouses','View locations and bins'),
  ('warehouses:manage','warehouses','Create and edit locations and bins'),
  ('inventory:read','inventory','View stock levels and movements'),
  ('inventory:receive','inventory','Receive stock into quarantine'),
  ('inventory:putaway','inventory','Put received stock into bins'),
  ('inventory:count','inventory','Submit stock counts'),
  ('inventory:adjust','inventory','Submit stock adjustments'),
  ('inventory:approve','inventory','Approve adjustments, counts and variances'),
  ('inventory:transfer','inventory','Create and dispatch stock transfers'),
  ('inventory:receive_transfer','inventory','Receive stock transfers'),
  ('inventory:export','inventory','Export stock data'),
  ('orders:read','orders','View orders'),
  ('orders:create','orders','Create orders'),
  ('orders:update','orders','Update order status and notes'),
  ('orders:cancel','orders','Cancel orders'),
  ('orders:export','orders','Export orders'),
  ('customers:read','customers','View customers without personal data'),
  ('customers:read_pii','customers','View customer phone, email and address'),
  ('customers:update','customers','Edit customers'),
  ('payments:read','payments','View payments'),
  ('payments:record','payments','Record COD collections'),
  ('refunds:request','payments','Request refunds'),
  ('refunds:approve','payments','Approve refunds (not own requests)'),
  ('reports:read','reports','View reports'),
  ('reports:finance','reports','View finance reports'),
  ('audit:read','audit','View audit log'),
  ('users:read','users','View staff'),
  ('users:manage','users','Invite, assign roles, deactivate staff'),
  ('roles:manage','users','Create and edit roles'),
  ('settings:manage','settings','Change organization settings');

-- Seeds the 7 system roles and their permissions for one organization.
create or replace function seed_org_roles(p_org uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
  rid uuid;
  perm text;
begin
  for t in select * from (values
    ('org_admin','مدير المنشأة','Organization admin', true),
    ('warehouse_supervisor','مشرف المخزن','Warehouse supervisor', true),
    ('warehouse_staff','موظف المخزن','Warehouse staff', false),
    ('sales_agent','مندوب المبيعات','Sales agent', false),
    ('support_agent','خدمة العملاء','Support agent', false),
    ('finance','المالية','Finance', false),
    ('viewer','مشاهد','Viewer', false)
  ) as x(name, ar, en, all_loc) loop
    insert into roles (organization_id, name, display_name_ar, display_name_en, all_locations, is_system)
    values (p_org, t.name, t.ar, t.en, t.all_loc, true)
    returning id into rid;

    for perm in
      select unnest(case t.name
        when 'org_admin' then (select array_agg(key) from permissions)
        when 'warehouse_supervisor' then array['catalog:read','warehouses:read','warehouses:manage',
          'inventory:read','inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
          'inventory:approve','inventory:transfer','inventory:receive_transfer','inventory:export',
          'orders:read','reports:read']
        when 'warehouse_staff' then array['catalog:read','warehouses:read','inventory:read',
          'inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
          'inventory:transfer','inventory:receive_transfer','orders:read']
        when 'sales_agent' then array['catalog:read','inventory:read','orders:read','orders:create',
          'orders:update','orders:cancel','customers:read','customers:read_pii','customers:update','reports:read']
        when 'support_agent' then array['catalog:read','orders:read','orders:update','customers:read',
          'customers:read_pii','customers:update','payments:read','refunds:request']
        when 'finance' then array['catalog:export','inventory:read','inventory:export','orders:read',
          'orders:export','customers:read','payments:read','payments:record','refunds:request',
          'refunds:approve','reports:read','reports:finance']
        when 'viewer' then array['catalog:read','warehouses:read','inventory:read','orders:read',
          'customers:read','payments:read','reports:read']
      end)
    loop
      insert into role_permissions (organization_id, role_id, permission_key)
      values (p_org, rid, perm);
    end loop;
  end loop;
end $$;

create or replace function trg_seed_org_roles()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform seed_org_roles(new.id);
  return new;
end $$;

create trigger organizations_seed_roles
after insert on organizations
for each row execute function trg_seed_org_roles();

-- -----------------------------------------------------------------------------
-- 10. STOCK FUNCTIONS (the only writers of stock_balances and stock_movements)
-- -----------------------------------------------------------------------------
create or replace function _bump_balance(
  p_org uuid, p_variant uuid, p_location uuid, p_bucket stock_bucket, p_delta integer
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_qty integer;
  v_allow boolean;
begin
  select allow_negative_stock into v_allow from organizations where id = p_org;
  insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity)
  values (p_org, p_variant, p_location, p_bucket, 0)
  on conflict (variant_id, location_id, bucket) do nothing;

  update stock_balances
     set quantity = quantity + p_delta, updated_at = now()
   where variant_id = p_variant and location_id = p_location and bucket = p_bucket
   returning quantity into v_qty;

  if v_qty < 0 and not v_allow then
    raise exception 'insufficient_stock' using errcode = 'P0001';
  end if;
end $$;

-- Manual adjustment or count result. Requires inventory:adjust.
create or replace function post_stock_movement(
  p_org uuid, p_variant uuid, p_location uuid, p_bucket stock_bucket,
  p_delta integer, p_reason text, p_reference_type text default null, p_reference_id uuid default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null or not app_has_perm(p_org, 'inventory:adjust') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not app_can_location(p_org, p_location) then
    raise exception 'forbidden_location' using errcode = '42501';
  end if;

  perform _bump_balance(p_org, p_variant, p_location, p_bucket, p_delta);

  insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                               reference_type, reference_id, actor_user_id)
  values (p_org, p_variant, p_location, p_bucket, p_delta, p_reason,
          p_reference_type, p_reference_id, auth.uid())
  returning id into v_id;

  insert into audit_logs (organization_id, actor_user_id, action, object_type, object_id, after)
  values (p_org, auth.uid(), 'inventory:adjust', 'stock_movement', v_id,
          jsonb_build_object('variant', p_variant, 'location', p_location,
                             'bucket', p_bucket, 'delta', p_delta, 'reason', p_reason));
  return v_id;
end $$;

-- Create a draft transfer. Requires inventory:transfer on both locations.
create or replace function create_transfer(
  p_org uuid, p_from uuid, p_to uuid, p_lines jsonb, p_notes text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_ref text;
  l jsonb;
begin
  if auth.uid() is null or not app_has_perm(p_org, 'inventory:transfer') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not (app_can_location(p_org, p_from) and app_can_location(p_org, p_to)) then
    raise exception 'forbidden_location' using errcode = '42501';
  end if;

  v_ref := 'TR-' || lpad(nextval('transfer_ref_seq')::text, 5, '0');
  insert into stock_transfers (organization_id, reference, from_location_id, to_location_id,
                               created_by, notes)
  values (p_org, v_ref, p_from, p_to, auth.uid(), p_notes)
  returning id into v_id;

  for l in select * from jsonb_array_elements(p_lines) loop
    insert into stock_transfer_lines (organization_id, transfer_id, variant_id, quantity_sent)
    values (p_org, v_id, (l->>'variant_id')::uuid, (l->>'quantity')::integer);
  end loop;

  insert into audit_logs (organization_id, actor_user_id, action, object_type, object_id, after)
  values (p_org, auth.uid(), 'inventory:transfer', 'stock_transfer', v_id,
          jsonb_build_object('reference', v_ref, 'from', p_from, 'to', p_to));
  return v_id;
end $$;

create sequence transfer_ref_seq;

-- Dispatch: source on_hand -> destination in_transit. Requires scope on source.
create or replace function dispatch_transfer(p_org uuid, p_transfer uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  t stock_transfers;
  l stock_transfer_lines;
begin
  select * into t from stock_transfers where id = p_transfer and organization_id = p_org for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if auth.uid() is null or not app_has_perm(p_org, 'inventory:transfer') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not app_can_location(p_org, t.from_location_id) then
    raise exception 'forbidden_location' using errcode = '42501';
  end if;
  if t.status <> 'draft' then raise exception 'invalid_status' using errcode = 'P0001'; end if;

  for l in select * from stock_transfer_lines where transfer_id = p_transfer loop
    perform _bump_balance(p_org, l.variant_id, t.from_location_id, 'on_hand', -l.quantity_sent);
    perform _bump_balance(p_org, l.variant_id, t.to_location_id, 'in_transit', l.quantity_sent);
    insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                                 reference_type, reference_id, actor_user_id)
    values (p_org, l.variant_id, t.from_location_id, 'on_hand', -l.quantity_sent, 'TRANSFER_OUT',
            'transfer', p_transfer, auth.uid()),
           (p_org, l.variant_id, t.to_location_id, 'in_transit', l.quantity_sent, 'TRANSFER_IN',
            'transfer', p_transfer, auth.uid());
  end loop;

  update stock_transfers
     set status = 'in_transit', dispatched_by = auth.uid(), dispatched_at = now()
   where id = p_transfer;
end $$;

-- Receive: destination in_transit -> on_hand (good) or damaged. Receiver must differ from dispatcher.
create or replace function receive_transfer(p_org uuid, p_transfer uuid, p_lines jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  t stock_transfers;
  l jsonb;
  v_variant uuid;
  v_good integer;
  v_bad integer;
  v_sent integer;
begin
  select * into t from stock_transfers where id = p_transfer and organization_id = p_org for update;
  if not found then raise exception 'not_found' using errcode = 'P0002'; end if;
  if auth.uid() is null or not app_has_perm(p_org, 'inventory:receive_transfer') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not app_can_location(p_org, t.to_location_id) then
    raise exception 'forbidden_location' using errcode = '42501';
  end if;
  if t.status <> 'in_transit' then raise exception 'invalid_status' using errcode = 'P0001'; end if;
  if t.dispatched_by = auth.uid() then raise exception 'four_eyes' using errcode = '42501'; end if;

  for l in select * from jsonb_array_elements(p_lines) loop
    v_variant := (l->>'variant_id')::uuid;
    v_good := coalesce((l->>'good')::integer, 0);
    v_bad := coalesce((l->>'damaged')::integer, 0);

    select quantity_sent into v_sent from stock_transfer_lines
      where transfer_id = p_transfer and variant_id = v_variant;
    if not found or v_good + v_bad > v_sent then
      raise exception 'invalid_line' using errcode = 'P0001';
    end if;

    perform _bump_balance(p_org, v_variant, t.to_location_id, 'in_transit', -v_sent);
    if v_good > 0 then
      perform _bump_balance(p_org, v_variant, t.to_location_id, 'on_hand', v_good);
    end if;
    if v_bad > 0 then
      perform _bump_balance(p_org, v_variant, t.to_location_id, 'damaged', v_bad);
    end if;
    if v_sent - v_good - v_bad > 0 then
      -- Unreceived remainder goes back to the source's on_hand, and is logged.
      perform _bump_balance(p_org, v_variant, t.from_location_id, 'on_hand', v_sent - v_good - v_bad);
      insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                                   reference_type, reference_id, actor_user_id)
      values (p_org, v_variant, t.from_location_id, 'on_hand', v_sent - v_good - v_bad,
              'TRANSFER_RETURN', 'transfer', p_transfer, auth.uid());
    end if;

    update stock_transfer_lines
       set quantity_received = v_good, quantity_damaged = v_bad
     where transfer_id = p_transfer and variant_id = v_variant;

    insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                                 reference_type, reference_id, actor_user_id)
    values (p_org, v_variant, t.to_location_id, 'in_transit', -v_sent, 'TRANSFER_RECEIVED',
            'transfer', p_transfer, auth.uid());
    if v_good > 0 then
      insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                                   reference_type, reference_id, actor_user_id)
      values (p_org, v_variant, t.to_location_id, 'on_hand', v_good, 'TRANSFER_RECEIVED',
              'transfer', p_transfer, auth.uid());
    end if;
    if v_bad > 0 then
      insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason,
                                   reference_type, reference_id, actor_user_id)
      values (p_org, v_variant, t.to_location_id, 'damaged', v_bad, 'TRANSFER_DAMAGED',
              'transfer', p_transfer, auth.uid());
    end if;
  end loop;

  update stock_transfers
     set status = 'received', received_by = auth.uid(), received_at = now()
   where id = p_transfer;
end $$;

-- -----------------------------------------------------------------------------
-- 11. ROW-LEVEL SECURITY
-- -----------------------------------------------------------------------------
-- Enable RLS on every table. Tables with no policy below are unreachable
-- through the API (they are written only by security definer functions).
do $$
declare r record;
begin
  for r in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', r.tablename);
  end loop;
end $$;

revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;

-- Organization and staff
create policy organizations_select on organizations for select using (app_is_member(id));
create policy organizations_update on organizations for update
  using (app_has_perm(id, 'settings:manage')) with check (app_has_perm(id, 'settings:manage'));

create policy permissions_select on permissions for select to authenticated using (true);

create policy roles_select on roles for select using (app_is_member(organization_id));
create policy roles_write on roles for all
  using (app_has_perm(organization_id, 'roles:manage'))
  with check (app_has_perm(organization_id, 'roles:manage'));

create policy role_permissions_select on role_permissions for select using (app_is_member(organization_id));
create policy role_permissions_write on role_permissions for all
  using (app_has_perm(organization_id, 'roles:manage'))
  with check (app_has_perm(organization_id, 'roles:manage'));

create policy users_select on users for select
  using (id = auth.uid() or app_has_perm(organization_id, 'users:read'));
create policy users_write on users for all
  using (app_has_perm(organization_id, 'users:manage'))
  with check (app_has_perm(organization_id, 'users:manage'));

create policy user_locations_select on user_locations for select
  using (app_has_perm(organization_id, 'users:read'));
create policy user_locations_write on user_locations for all
  using (app_has_perm(organization_id, 'users:manage'))
  with check (app_has_perm(organization_id, 'users:manage'));

-- Catalog
create policy categories_select on categories for select using (app_has_perm(organization_id, 'catalog:read'));
create policy categories_write on categories for all
  using (app_has_perm(organization_id, 'catalog:update')) with check (app_has_perm(organization_id, 'catalog:update'));

create policy products_select on products for select using (app_has_perm(organization_id, 'catalog:read'));
create policy products_insert on products for insert with check (app_has_perm(organization_id, 'catalog:create'));
create policy products_update on products for update
  using (app_has_perm(organization_id, 'catalog:update')) with check (app_has_perm(organization_id, 'catalog:update'));

create policy variants_select on variants for select using (app_has_perm(organization_id, 'catalog:read'));
create policy variants_insert on variants for insert with check (app_has_perm(organization_id, 'catalog:create'));
create policy variants_update on variants for update
  using (app_has_perm(organization_id, 'catalog:update')) with check (app_has_perm(organization_id, 'catalog:update'));

create policy bundle_components_select on bundle_components for select using (app_has_perm(organization_id, 'catalog:read'));
create policy bundle_components_write on bundle_components for all
  using (app_has_perm(organization_id, 'catalog:update')) with check (app_has_perm(organization_id, 'catalog:update'));

-- Locations and bins
create policy locations_select on locations for select
  using (app_has_perm(organization_id, 'warehouses:read') and app_can_location(organization_id, id));
create policy locations_write on locations for all
  using (app_has_perm(organization_id, 'warehouses:manage'))
  with check (app_has_perm(organization_id, 'warehouses:manage'));

create policy bins_select on bins for select
  using (app_has_perm(organization_id, 'warehouses:read') and app_can_location(organization_id, location_id));
create policy bins_write on bins for all
  using (app_has_perm(organization_id, 'warehouses:manage'))
  with check (app_has_perm(organization_id, 'warehouses:manage'));

-- Stock: read is location-scoped. Writes happen only through the functions above.
create policy stock_balances_select on stock_balances for select
  using (app_has_perm(organization_id, 'inventory:read') and app_can_location(organization_id, location_id));
create policy stock_movements_select on stock_movements for select
  using (app_has_perm(organization_id, 'inventory:read') and app_can_location(organization_id, location_id));
create policy stock_reservations_select on stock_reservations for select
  using (app_has_perm(organization_id, 'inventory:read') and app_can_location(organization_id, location_id));

create policy stock_transfers_select on stock_transfers for select
  using (app_has_perm(organization_id, 'inventory:read')
         and (app_can_location(organization_id, from_location_id)
              or app_can_location(organization_id, to_location_id)));
create policy stock_transfer_lines_select on stock_transfer_lines for select
  using (app_has_perm(organization_id, 'inventory:read') and exists (
    select 1 from stock_transfers t where t.id = transfer_id
      and (app_can_location(t.organization_id, t.from_location_id)
           or app_can_location(t.organization_id, t.to_location_id))));

-- Customers. Full base table needs customers:read_pii; the masked view serves the rest.
create policy customers_select on customers for select using (app_has_perm(organization_id, 'customers:read_pii'));
create policy customers_insert on customers for insert with check (app_has_perm(organization_id, 'customers:update'));
create policy customers_update on customers for update
  using (app_has_perm(organization_id, 'customers:update')) with check (app_has_perm(organization_id, 'customers:update'));

create policy addresses_select on addresses for select using (app_has_perm(organization_id, 'customers:read_pii'));
create policy addresses_write on addresses for all
  using (app_has_perm(organization_id, 'customers:update')) with check (app_has_perm(organization_id, 'customers:update'));

create view customers_public with (security_invoker = false) as
  select id, organization_id,
         left(phone_e164, 6) || '******' as phone_masked,
         full_name, tags, created_at
  from customers
  where app_has_perm(organization_id, 'customers:read');

-- Orders
create policy orders_select on orders for select
  using (app_has_perm(organization_id, 'orders:read')
         and (location_id is null or app_can_location(organization_id, location_id)));
create policy orders_insert on orders for insert
  with check (app_has_perm(organization_id, 'orders:create'));
create policy orders_update on orders for update
  using (app_has_perm(organization_id, 'orders:update')
         and (location_id is null or app_can_location(organization_id, location_id)))
  with check (app_has_perm(organization_id, 'orders:update'));

create policy order_items_select on order_items for select using (app_has_perm(organization_id, 'orders:read'));
create policy order_items_insert on order_items for insert with check (app_has_perm(organization_id, 'orders:create'));

create policy order_events_select on order_events for select
  using (app_has_perm(organization_id, 'orders:read'));
create policy order_events_insert on order_events for insert
  with check (app_has_perm(organization_id, 'orders:update'));

create policy payments_select on payments for select using (app_has_perm(organization_id, 'payments:read'));
create policy payments_insert on payments for insert with check (app_has_perm(organization_id, 'payments:record'));
create policy payments_update on payments for update
  using (app_has_perm(organization_id, 'payments:record')) with check (app_has_perm(organization_id, 'payments:record'));

create policy refunds_select on refunds for select using (app_has_perm(organization_id, 'payments:read'));
create policy refunds_insert on refunds for insert
  with check (app_has_perm(organization_id, 'refunds:request') and requested_by = auth.uid());
create policy refunds_decide on refunds for update
  using (app_has_perm(organization_id, 'refunds:approve') and requested_by <> auth.uid())
  with check (app_has_perm(organization_id, 'refunds:approve') and approved_by = auth.uid());

-- Audit and outbox: read only for auditors. Writes come from security definer functions.
create policy audit_logs_select on audit_logs for select using (app_has_perm(organization_id, 'audit:read'));
create policy outbox_none on outbox_events for select using (false);

-- Privileges the API role needs
grant select, insert, update on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;
grant select on customers_public to authenticated;
revoke delete on all tables in schema public from authenticated;

-- Append-only enforcement. Must come after the grants above.
revoke update, delete on audit_logs, stock_movements, order_events from authenticated;
