-- =============================================================================
-- Operix RBAC: per-organization roles and permissions, location scope,
-- escalation guards, bootstrap, and row-level security on every table.
-- Runs on any PostgreSQL 15+ after the shim and the base schema.
-- Design: docs/design/rbac-erp-schema.md. Hardening history and the review it
-- passed: docs/archive/supabase-rbac-v1/ and audit/05-gaps.md (A1-A22).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Permission catalogue, roles, location assignments
-- -----------------------------------------------------------------------------
create table permissions (
  key         text primary key,
  module      text not null,
  description text not null
);

insert into permissions (key, module, description) values
  ('catalog:read','catalog','View products and variants'),
  ('catalog:create','catalog','Create products and variants'),
  ('catalog:update','catalog','Edit products and variants'),
  ('catalog:import','catalog','Bulk import products'),
  ('catalog:export','catalog','Export the catalogue'),
  ('warehouses:read','warehouses','View locations and bins'),
  ('warehouses:manage','warehouses','Create and edit locations and bins'),
  ('inventory:read','inventory','View stock levels and movements'),
  ('inventory:receive','inventory','Receive stock'),
  ('inventory:putaway','inventory','Put received stock into bins'),
  ('inventory:count','inventory','Submit stock counts'),
  ('inventory:adjust','inventory','Submit stock adjustments'),
  ('inventory:approve','inventory','Approve adjustments, counts and variances'),
  ('inventory:transfer','inventory','Move stock between locations'),
  ('inventory:receive_transfer','inventory','Receive stock moved from another location'),
  ('inventory:export','inventory','Export stock data'),
  ('orders:read','orders','View orders'),
  ('orders:create','orders','Create orders'),
  ('orders:update','orders','Update orders'),
  ('orders:cancel','orders','Cancel orders'),
  ('orders:export','orders','Export orders'),
  ('shipments:read','orders','View shipments and tracking'),
  ('shipments:manage','orders','Create and update shipments'),
  ('customers:read','customers','View customers'),
  ('customers:read_pii','customers','View customer phone, email and address'),
  ('customers:update','customers','Edit customers'),
  ('payments:read','payments','View payments and refunds'),
  ('payments:record','payments','Record COD collections and settlements'),
  ('refunds:request','payments','Request refunds'),
  ('refunds:approve','payments','Approve refunds (not your own)'),
  ('purchasing:read','purchasing','View suppliers and purchase orders'),
  ('purchasing:manage','purchasing','Manage suppliers and purchase orders'),
  ('reports:read','reports','View reports'),
  ('reports:finance','reports','View finance reports'),
  ('audit:read','audit','View the audit log'),
  ('users:read','users','View staff'),
  ('users:manage','users','Invite staff, assign roles and locations, deactivate'),
  ('roles:manage','users','Create and edit custom roles'),
  ('settings:manage','settings','Change organization settings and integrations');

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
  organization_id uuid not null references organizations(id) on delete cascade,
  role_id         uuid not null,
  permission_key  text not null references permissions(key),
  primary key (role_id, permission_key),
  foreign key (role_id, organization_id) references roles(id, organization_id) on delete cascade
);
create index role_permissions_role_idx on role_permissions (role_id, permission_key);

-- memberships.role becomes a real reference to the organization's roles.
-- ON UPDATE CASCADE: renaming a custom role follows through to its members.
alter table memberships
  add constraint memberships_role_fkey foreign key (organization_id, role)
  references roles (organization_id, name) on update cascade;
-- Standalone organizations: a person belongs to exactly one.
alter table memberships add constraint memberships_one_org_per_user unique (user_id);

-- Locations a member may act on; ignored for roles with all_locations.
alter table locations add constraint locations_id_org_key unique (id, organization_id);
create table user_locations (
  organization_id uuid not null references organizations(id) on delete cascade,
  user_id         uuid not null references users(id) on delete cascade,
  location_id     uuid not null,
  granted_by      uuid references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  primary key (user_id, location_id),
  foreign key (location_id, organization_id) references locations(id, organization_id) on delete cascade
);

-- -----------------------------------------------------------------------------
-- 2. Access helpers (security definer; used by RLS and guards)
-- -----------------------------------------------------------------------------
create or replace function app_is_member(p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from memberships m
                 where m.user_id = auth.uid() and m.organization_id = p_org and m.active);
$$;

create or replace function app_has_perm(p_org uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
    join role_permissions rp on rp.role_id = r.id
    where m.user_id = auth.uid() and m.organization_id = p_org and m.active
      and rp.permission_key = p_perm);
$$;

create or replace function app_has_any_perm(p_org uuid, p_perms text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
    join role_permissions rp on rp.role_id = r.id
    where m.user_id = auth.uid() and m.organization_id = p_org and m.active
      and rp.permission_key = any (p_perms));
$$;

create or replace function app_can_location(p_org uuid, p_location uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
    where m.user_id = auth.uid() and m.organization_id = p_org and m.active
      and (r.all_locations or exists (
        select 1 from user_locations ul
        where ul.user_id = m.user_id and ul.location_id = p_location)));
$$;

-- Service role / jobs (no signed-in user) and bootstrap bypass the guards.
create or replace function app_is_privileged_context()
returns boolean language sql stable as $$
  select auth.uid() is null or coalesce(current_setting('app.bootstrap', true), '') = 'on';
$$;

-- Caller holds every permission of the named role, and all_locations if it has it.
create or replace function app_covers_role(p_org uuid, p_role text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
           select 1 from roles r join role_permissions rp on rp.role_id = r.id
           where r.organization_id = p_org and r.name = p_role
             and not app_has_perm(p_org, rp.permission_key))
     and (not coalesce((select all_locations from roles
                        where organization_id = p_org and name = p_role), false)
          or exists (select 1 from memberships m
                     join roles r on r.organization_id = m.organization_id and r.name = m.role
                     where m.user_id = auth.uid() and m.organization_id = p_org
                       and m.active and r.all_locations));
$$;

-- -----------------------------------------------------------------------------
-- 3. System role templates, seeded for every new organization
-- -----------------------------------------------------------------------------
create or replace function seed_org_roles(p_org uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  t record;
  rid uuid;
begin
  for t in select * from (values
    ('owner',                'المالك',            'Owner',                true),
    ('manager',              'المدير',            'Manager',              false),
    ('warehouse_supervisor', 'مشرف المخزن',       'Warehouse supervisor', true),
    ('warehouse',            'موظف المخزن',       'Warehouse staff',      false),
    ('sales_agent',          'مندوب المبيعات',     'Sales agent',          false),
    ('support',              'خدمة العملاء',       'Support agent',        false),
    ('finance',              'المالية',           'Finance',              false),
    ('viewer',               'مشاهد',             'Viewer',               false)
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
        'audit:read','users:read']
      when 'warehouse_supervisor' then array['shipments:read','catalog:read','warehouses:read','warehouses:manage',
        'inventory:read','inventory:receive','inventory:putaway','inventory:count','inventory:adjust',
        'inventory:approve','inventory:transfer','inventory:receive_transfer','inventory:export',
        'orders:read','shipments:manage','purchasing:read','purchasing:manage','reports:read']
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
        'customers:read','payments:read','reports:read']
    end) as k;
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
-- 4. Escalation guards
-- -----------------------------------------------------------------------------
-- memberships: identity is immutable, you can't change your own role or
-- status, and you can only manage people you outrank.
create or replace function trg_memberships_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.user_id <> old.user_id or new.organization_id <> old.organization_id then
      raise exception 'immutable_identity' using errcode = '42501';
    end if;
    if new.role is not distinct from old.role and new.active is not distinct from old.active then
      return new;
    end if;
    if new.user_id = auth.uid() then
      raise exception 'cannot_change_own_role_or_status' using errcode = '42501';
    end if;
    if not app_covers_role(old.organization_id, old.role) then
      raise exception 'cannot_manage_user_above_own_permissions' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'INSERT' and new.user_id = auth.uid() then
    raise exception 'cannot_add_self' using errcode = '42501';
  end if;
  if not app_covers_role(new.organization_id, new.role) then
    raise exception 'cannot_grant_role_above_own_permissions' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger memberships_guard
before insert or update on memberships
for each row execute function trg_memberships_guard();

-- An organization that has an active owner always keeps at least one.
create or replace function trg_memberships_keep_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return null;                                   -- maintenance and jobs, not a person
  end if;
  if not (old.role = 'owner' and old.active) then
    return null;                                   -- the change can't remove an owner
  end if;
  if not exists (select 1 from organizations where id = old.organization_id) then
    return null;                                   -- the organization itself is being deleted
  end if;
  if not exists (select 1 from memberships m
                 where m.organization_id = old.organization_id
                   and m.role = 'owner' and m.active) then
    raise exception 'organization_needs_an_active_owner' using errcode = '42501';
  end if;
  return null;
end $$;

create constraint trigger memberships_keep_owner
after update or delete on memberships
deferrable initially deferred
for each row execute function trg_memberships_keep_owner();

-- roles: system roles are read-only; all_locations only if you have it.
create or replace function trg_roles_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return coalesce(new, old);
  end if;
  if (tg_op = 'INSERT' and new.is_system)
     or (tg_op in ('UPDATE','DELETE') and old.is_system)
     or (tg_op = 'UPDATE' and new.is_system) then
    raise exception 'system_role_is_read_only' using errcode = '42501';
  end if;
  if tg_op in ('INSERT','UPDATE') and new.all_locations and not exists (
       select 1 from memberships m
       join roles r on r.organization_id = m.organization_id and r.name = m.role
       where m.user_id = auth.uid() and m.organization_id = new.organization_id
         and m.active and r.all_locations) then
    raise exception 'cannot_grant_all_locations' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

create trigger roles_guard
before insert or update or delete on roles
for each row execute function trg_roles_guard();

-- role_permissions: grant only what you hold; never on system roles.
create or replace function trg_role_permissions_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_system boolean;
begin
  if app_is_privileged_context() then
    return coalesce(new, old);
  end if;
  select is_system into v_system from roles where id = coalesce(new.role_id, old.role_id);
  if v_system then
    raise exception 'system_role_is_read_only' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' and not app_has_perm(new.organization_id, new.permission_key) then
    raise exception 'cannot_grant_permission_you_lack' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

create trigger role_permissions_guard
before insert or delete on role_permissions
for each row execute function trg_role_permissions_guard();

-- user_locations: only locations you can reach, never your own.
create or replace function trg_user_locations_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare r user_locations := coalesce(new, old);
begin
  if app_is_privileged_context() then
    return r;
  end if;
  if r.user_id = auth.uid() then
    raise exception 'cannot_change_own_locations' using errcode = '42501';
  end if;
  if not app_can_location(r.organization_id, r.location_id) then
    raise exception 'forbidden_location' using errcode = '42501';
  end if;
  return r;
end $$;

create trigger user_locations_guard
before insert or update or delete on user_locations
for each row execute function trg_user_locations_guard();

-- -----------------------------------------------------------------------------
-- 5. Bootstrap: a signed-in person with no organization creates one and owns it.
-- -----------------------------------------------------------------------------
create or replace function bootstrap_organization(p_name text, p_slug text, p_full_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_email text := nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email';
  v_org   uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if exists (select 1 from memberships where user_id = v_uid) then
    raise exception 'already_in_organization' using errcode = '42501';
  end if;

  perform set_config('app.bootstrap', 'on', true);

  -- Supabase Auth users get their identity row here; local-auth users have one already.
  insert into users (id, email, full_name)
  values (v_uid, coalesce(v_email, v_uid::text || '@users.invalid'), p_full_name)
  on conflict (id) do update set full_name = coalesce(users.full_name, excluded.full_name);

  insert into organizations (name, slug) values (p_name, p_slug) returning id into v_org;
  insert into memberships (organization_id, user_id, role) values (v_org, v_uid, 'owner');
  insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, after)
  values (v_org, 'user', v_uid::text, 'organization.bootstrap', 'organization', v_org::text,
          jsonb_build_object('name', p_name, 'slug', p_slug));

  perform set_config('app.bootstrap', 'off', true);
  return v_org;
end $$;

-- -----------------------------------------------------------------------------
-- 6. Row-level security
-- -----------------------------------------------------------------------------
-- Generic policies, one row per table: who may read, who may write, and the
-- column (if any) that ties a row to a location for location scope.
-- `null` keys mean "any active member of the organization". Route guards in
-- the API check the precise permission; RLS keeps the organization boundary,
-- the module boundary and the location boundary in the database.
create temporary table rls_map (tbl text, read_keys text[], write_keys text[], loc_col text);

insert into rls_map values
  -- catalog
  ('products',          '{catalog:read}', '{catalog:create,catalog:update,catalog:import}', null),
  ('variants',          '{catalog:read}', '{catalog:create,catalog:update,catalog:import}', null),
  ('bundle_components', '{catalog:read}', '{catalog:create,catalog:update,catalog:import}', null),
  -- warehouses (location-scoped)
  ('locations', '{warehouses:read,inventory:read}', '{warehouses:manage}', 'id'),
  ('bins',      '{warehouses:read,inventory:read}', '{warehouses:manage}', 'location_id'),
  -- inventory (location-scoped where the row has a location). Order flows
  -- reserve and consume stock, so order writers may write here too.
  ('stock_balances',     '{inventory:read,orders:create,orders:update}', '{inventory:adjust,inventory:receive,inventory:putaway,inventory:count,inventory:transfer,inventory:receive_transfer,warehouses:manage,orders:create,orders:update,orders:cancel,shipments:manage}', 'location_id'),
  ('stock_movements',    '{inventory:read}', '{inventory:adjust,inventory:receive,inventory:putaway,inventory:count,inventory:transfer,inventory:receive_transfer,warehouses:manage,orders:create,orders:update,orders:cancel,shipments:manage}', 'location_id'),
  ('stock_reservations', '{inventory:read,orders:read}', '{inventory:adjust,inventory:transfer,orders:create,orders:update,orders:cancel,shipments:manage}', 'location_id'),
  ('bin_stock',          '{inventory:read}', '{inventory:adjust,inventory:receive,inventory:putaway,inventory:count,inventory:transfer,inventory:receive_transfer,shipments:manage}', null),
  ('cycle_counts',       '{inventory:read}', '{inventory:count,inventory:adjust,inventory:approve}', 'location_id'),
  ('receipts',           '{inventory:read,purchasing:read}', '{inventory:receive,inventory:putaway,inventory:approve}', 'location_id'),
  ('receipt_lines',      '{inventory:read,purchasing:read}', '{inventory:receive,inventory:putaway,inventory:approve}', null),
  ('pick_batches',       '{inventory:read,orders:read}', '{inventory:adjust,shipments:manage,orders:update}', null),
  ('pick_lines',         '{inventory:read,orders:read}', '{inventory:adjust,shipments:manage,orders:update}', null),
  ('pick_events',        '{inventory:read,orders:read}', '{inventory:adjust,shipments:manage,orders:update}', null),
  ('pack_records',       '{inventory:read,orders:read}', '{inventory:adjust,shipments:manage,orders:update}', null),
  ('pack_errors',        '{inventory:read,orders:read}', '{inventory:adjust,shipments:manage,orders:update}', null),
  -- orders and fulfilment
  ('orders',                '{orders:read}', '{orders:create,orders:update,orders:cancel,shipments:manage}', null),
  ('order_lines',           '{orders:read}', '{orders:create,orders:update}', null),
  ('order_events',          '{orders:read}', '{orders:create,orders:update,orders:cancel,shipments:manage,payments:record,refunds:request,refunds:approve}', null),
  ('order_number_counters', '{orders:read}', '{orders:create}', null),
  ('exceptions',            '{orders:read,inventory:read}', '{orders:create,orders:update,orders:cancel,shipments:manage,inventory:adjust,inventory:receive,payments:record}', null),
  ('risk_scores',           '{orders:read}', '{orders:create,orders:update}', null),
  ('cod_tasks',             '{orders:read}', '{orders:update,payments:record}', null),
  ('cod_attempts',          '{orders:read}', '{orders:update,payments:record}', null),
  ('shipments',             '{shipments:read,orders:read}', '{shipments:manage,orders:update}', null),
  ('shipment_events',       '{shipments:read,orders:read}', '{shipments:manage,orders:update}', null),
  ('shipment_requests',     '{shipments:read,orders:read}', '{shipments:manage,orders:update}', null),
  ('returns',               '{orders:read}', '{orders:update,refunds:request,inventory:receive}', null),
  ('return_lines',          '{orders:read}', '{orders:update,refunds:request,inventory:receive}', null),
  ('claims',                '{orders:read,payments:read}', '{orders:update,payments:record}', null),
  ('notifications',         '{orders:read,customers:read}', '{orders:create,orders:update,shipments:manage,customers:update}', null),
  -- customers and CRM
  ('customers',         '{customers:read}', '{customers:update,orders:create,orders:update}', null),
  ('addresses',         '{customers:read}', '{customers:update,orders:create,orders:update}', null),
  ('customer_profiles', '{customers:read}', '{customers:update,orders:create,orders:update}', null),
  ('consents',          '{customers:read}', '{customers:update}', null),
  ('segments',          '{customers:read}', '{customers:update}', null),
  ('segment_members',   '{customers:read}', '{customers:update}', null),
  ('leads',             '{customers:read}', '{customers:update}', null),
  ('conversations',     '{customers:read}', '{customers:update}', null),
  ('tickets',           '{customers:read}', '{customers:update}', null),
  ('ticket_messages',   '{customers:read}', '{customers:update}', null),
  ('macros',            '{customers:read}', '{customers:update}', null),
  ('channels',          '{customers:read}', '{customers:update,settings:manage}', null),
  -- money
  ('payments',         '{payments:read,orders:read}', '{payments:record,refunds:request,refunds:approve,orders:create,orders:update}', null),
  ('refunds',          '{payments:read}', '{refunds:request,refunds:approve,payments:record}', null),
  ('settlement_files', '{payments:read}', '{payments:record}', null),
  ('settlement_lines', '{payments:read}', '{payments:record}', null),
  -- purchasing
  ('purchase_orders',     '{purchasing:read}', '{purchasing:manage}', null),
  ('po_lines',            '{purchasing:read}', '{purchasing:manage}', null),
  ('po_events',           '{purchasing:read}', '{purchasing:manage,inventory:receive}', null),
  ('suppliers',           '{purchasing:read}', '{purchasing:manage}', null),
  ('supplier_skus',       '{purchasing:read}', '{purchasing:manage}', null),
  ('supplier_scorecards', '{purchasing:read,reports:read}', '{purchasing:manage}', null),
  ('landed_costs',        '{purchasing:read,reports:finance}', '{purchasing:manage,payments:record}', null),
  -- analytics
  ('kpi_snapshots',      '{reports:read}', null, null),
  ('carrier_scorecards', '{reports:read,shipments:read}', null, null),
  ('alerts',             null, null, null),
  -- integrations, automation, platform (members; route guards check settings:manage)
  ('api_keys',              '{settings:manage}', '{settings:manage}', null),
  ('webhook_subscriptions', '{settings:manage}', '{settings:manage}', null),
  ('webhook_deliveries',    '{settings:manage}', null, null),
  ('tenant_settings',       null, '{settings:manage}', null),
  ('connectors',            null, null, null),
  ('bosta_connections',     null, '{settings:manage}', null),
  ('shopify_connections',   null, '{settings:manage}', null),
  ('shopify_order_imports', null, null, null),
  ('shopify_product_links', null, null, null),
  ('shopify_product_syncs', null, null, null),
  ('shopify_variant_links', null, null, null),
  ('automations',           null, '{settings:manage}', null),
  ('automation_runs',       null, null, null),
  ('dlq_entries',           '{settings:manage}', '{settings:manage}', null),
  ('outbox_events',         null, null, null),
  ('processed_events',      null, null, null);

do $$
declare
  m record;
  read_check  text;
  write_check text;
  scope       text;
begin
  -- Every table in the schema must be covered, by the map or by section 7.
  if exists (
    select 1 from pg_tables t
    where t.schemaname = 'public'
      and t.tablename not in (select tbl from rls_map)
      and t.tablename not in ('organizations','users','memberships','roles','role_permissions',
                              'permissions','user_locations','audit_log')
  ) then
    raise exception 'tables without an RLS rule: %', (
      select string_agg(t.tablename, ', ') from pg_tables t
      where t.schemaname = 'public'
        and t.tablename not in (select tbl from rls_map)
        and t.tablename not in ('organizations','users','memberships','roles','role_permissions',
                                'permissions','user_locations','audit_log'));
  end if;

  for m in select * from rls_map loop
    scope := case when m.loc_col is null then ''
                  else format(' and app_can_location(organization_id, %I)', m.loc_col) end;
    read_check := case when m.read_keys is null then 'app_is_member(organization_id)'
                       else format('app_has_any_perm(organization_id, %L::text[])', m.read_keys) end;
    write_check := case when m.write_keys is null then 'app_is_member(organization_id)'
                        else format('app_has_any_perm(organization_id, %L::text[])', m.write_keys) end;

    execute format('alter table %I enable row level security', m.tbl);
    execute format('create policy %I on %I for select using (%s%s)',
                   m.tbl || '_read', m.tbl, read_check, scope);
    execute format('create policy %I on %I for insert with check (%s%s)',
                   m.tbl || '_insert', m.tbl, write_check, scope);
    execute format('create policy %I on %I for update using (%s%s) with check (%s%s)',
                   m.tbl || '_update', m.tbl, write_check, scope, write_check, scope);
    execute format('create policy %I on %I for delete using (%s%s)',
                   m.tbl || '_delete', m.tbl, write_check, scope);
  end loop;
end $$;

drop table rls_map;

-- -----------------------------------------------------------------------------
-- 7. RLS for the identity, access-control and audit tables
-- -----------------------------------------------------------------------------
alter table organizations enable row level security;
create policy organizations_read on organizations for select using (app_is_member(id));
create policy organizations_update on organizations for update
  using (app_has_perm(id, 'settings:manage')) with check (app_has_perm(id, 'settings:manage'));
-- No insert or delete: organizations are created by bootstrap_organization.

alter table users enable row level security;
create policy users_read on users for select using (
  id = auth.uid()
  or exists (select 1 from memberships m
             where m.user_id = users.id and app_has_perm(m.organization_id, 'users:read')));
create policy users_insert on users for insert with check (
  exists (select 1 from memberships me
          where me.user_id = auth.uid() and app_has_perm(me.organization_id, 'users:manage')));
create policy users_update on users for update
  using (id = auth.uid()
         or exists (select 1 from memberships m
                    where m.user_id = users.id and app_has_perm(m.organization_id, 'users:manage')))
  with check (true);

alter table memberships enable row level security;
create policy memberships_read on memberships for select using (app_is_member(organization_id));
create policy memberships_write on memberships for all
  using (app_has_perm(organization_id, 'users:manage'))
  with check (app_has_perm(organization_id, 'users:manage'));

alter table permissions enable row level security;
create policy permissions_read on permissions for select using (true);

alter table roles enable row level security;
create policy roles_read on roles for select using (app_is_member(organization_id));
create policy roles_write on roles for all
  using (app_has_perm(organization_id, 'roles:manage'))
  with check (app_has_perm(organization_id, 'roles:manage'));

alter table role_permissions enable row level security;
create policy role_permissions_read on role_permissions for select using (app_is_member(organization_id));
create policy role_permissions_write on role_permissions for all
  using (app_has_perm(organization_id, 'roles:manage'))
  with check (app_has_perm(organization_id, 'roles:manage'));

alter table user_locations enable row level security;
create policy user_locations_read on user_locations for select
  using (user_id = auth.uid() or app_has_perm(organization_id, 'users:read'));
create policy user_locations_write on user_locations for all
  using (app_has_perm(organization_id, 'users:manage'))
  with check (app_has_perm(organization_id, 'users:manage'));

-- Audit: members append entries; a user entry must name the signed-in user.
alter table audit_log enable row level security;
create policy audit_log_read on audit_log for select using (app_has_perm(organization_id, 'audit:read'));
create policy audit_log_insert on audit_log for insert with check (
  app_is_member(organization_id)
  and (actor_type <> 'user' or actor_id = auth.uid()::text));

-- -----------------------------------------------------------------------------
-- 8. Privileges
-- -----------------------------------------------------------------------------
-- Nothing in public is reachable through Supabase's auto-generated REST API
-- (anon / authenticated): every access goes through the Operix API.
revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from public, anon, authenticated;
alter default privileges in schema public revoke all on sequences from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- The API's per-user role. RLS applies to it.
grant usage on schema public to ops_app;
grant select, insert, update, delete on all tables in schema public to ops_app;
grant usage, select, update on all sequences in schema public to ops_app;
grant execute on all functions in schema public to ops_app;
alter default privileges in schema public grant select, insert, update, delete on tables to ops_app;
alter default privileges in schema public grant usage, select, update on sequences to ops_app;
alter default privileges in schema public grant execute on functions to ops_app;

-- Append-only audit trail.
revoke update, delete, truncate on audit_log from ops_app;
-- Internal helpers are not callable directly, even by ops_app.
revoke execute on function seed_org_roles(uuid), trg_seed_org_roles(), trg_memberships_guard(),
  trg_memberships_keep_owner(), trg_roles_guard(), trg_role_permissions_guard(),
  trg_user_locations_guard(), app_is_privileged_context() from ops_app;
