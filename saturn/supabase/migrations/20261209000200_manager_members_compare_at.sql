-- Managers manage the team, and variants carry a compare-at price.
--
-- 1. The manager role gains users:manage in every business, and new
--    businesses are seeded with it. The escalation guards still apply: a
--    manager adds, changes and removes only people whose role they fully
--    cover (never an owner, a finance member or a warehouse supervisor),
--    never themselves.
-- 2. variants.compare_at_price_minor: the "was" price Shopify shows struck
--    through, synced both ways with the variant price.

-- -----------------------------------------------------------------------------
-- 1. Manager: users:manage
-- -----------------------------------------------------------------------------
insert into role_permissions (organization_id, role_id, permission_key)
select r.organization_id, r.id, 'users:manage'
  from roles r
 where r.name = 'manager' and r.is_system
   and not exists (select 1 from role_permissions rp
                    where rp.role_id = r.id and rp.permission_key = 'users:manage');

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
        'audit:read','users:read','users:manage']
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

revoke execute on function seed_org_roles(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Compare-at price
-- -----------------------------------------------------------------------------
alter table variants add column if not exists compare_at_price_minor integer;
alter table variants drop constraint if exists variants_compare_at_nonnegative;
alter table variants add constraint variants_compare_at_nonnegative
  check (compare_at_price_minor is null or compare_at_price_minor >= 0);

-- Sales per product (order counts, best sellers) read order lines by variant.
create index if not exists order_lines_tenant_variant_idx
  on order_lines (organization_id, variant_id);

-- -----------------------------------------------------------------------------
-- 3. Platform audit log
-- -----------------------------------------------------------------------------
-- What the platform administrator did that outlives a business: a deleted
-- business takes its own audit_log with it, so its deletion is kept here.
-- The column is business_id (not organization_id, and no foreign key) so the
-- business purge never touches these rows. Service context only.
create table if not exists platform_audit_log (
  id            bigint generated always as identity primary key,
  actor_user_id uuid references users(id) on delete set null,
  action        text not null,
  business_id   uuid,
  details       jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists platform_audit_log_business_idx on platform_audit_log (business_id, created_at desc);
alter table platform_audit_log enable row level security;
revoke all on platform_audit_log from public, anon, authenticated;
