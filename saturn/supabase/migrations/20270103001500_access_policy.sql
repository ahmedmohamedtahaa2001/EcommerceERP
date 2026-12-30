-- The access policy the owner approved on 2026-12-30 (G02), next to today's.
-- organizations.access_policy says which one counts: 'current' (as before) or
-- 'approved'. Every business starts and stays on 'current' until its owner
-- switches, so this file changes nobody's access. New keys are given to the
-- roles now, but nothing reads them under 'current'.
-- Nobody is moved to a new role: the four new roles are templates to assign.
-- Going back: select set_access_policy(org, 'current'); the file itself: drop
-- the function, the column, and the new roles and keys once nobody has them.
-- Design: madar-rea/modules/team-roles/saturn-design.md

set local lock_timeout = '5s';

alter table organizations add column if not exists access_policy text not null default 'current';
alter table organizations drop constraint if exists organizations_access_policy_check;
alter table organizations add constraint organizations_access_policy_check check (access_policy in ('current', 'approved'));

-- Roles whose promise only holds under the approved rules: the four templates
-- below and every role an owner makes. Only who manages roles gives them.
alter table roles add column if not exists approved_only boolean not null default false;

insert into permissions (key, module, description) values
  ('customers:read_phone_masked', 'customers', 'See the last digits of a customer''s phone'),
  ('customers:export', 'customers', 'Download customers'),
  ('carts:read_contacts', 'customers', 'See phones on abandoned carts'),
  ('orders:record_refusal', 'orders', 'Record that a customer refused the order'),
  ('orders:request_cancel', 'orders', 'Ask for a cancellation'),
  ('orders:approve_cancel', 'orders', 'Approve a cancellation (not your own)'),
  ('supplier_bills:submit', 'purchasing', 'Enter and submit supplier bills'),
  ('supplier_bills:review', 'purchasing', 'Review submitted supplier bills'),
  ('supplier_bills:approve', 'purchasing', 'Approve supplier bills within the limit (not your own)'),
  ('supplier_bills:override', 'purchasing', 'Approve and pay the same bill, with a written reason'),
  ('supplier_payments:record', 'purchasing', 'Record payments to suppliers')
on conflict (key) do nothing;

-- The new keys on the old roles, and the four new roles. Safe to repeat.
create or replace function seed_approved_access(p_org uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into roles (organization_id, name, display_name_ar, display_name_en, all_locations, is_system, approved_only)
  values
    (p_org, 'customer_service', 'خدمة ومبيعات', 'Customer service', false, true, true),
    (p_org, 'supervisor', 'مشرف', 'Supervisor', false, true, true),
    (p_org, 'finance_manager', 'مدير مالي', 'Finance manager', false, true, true),
    (p_org, 'procurement', 'المشتريات', 'Procurement', false, true, true)
  on conflict (organization_id, name) do nothing;

  insert into role_permissions (organization_id, role_id, permission_key)
  select p_org, r.id, k.key
    from roles r
    join (
      select 'owner' as role, key from permissions
      union all select 'manager', unnest(array['customers:read_phone_masked','customers:export','carts:read_contacts',
        'orders:record_refusal','orders:request_cancel','orders:approve_cancel'])
      union all select x, unnest(array['carts:read_contacts','orders:record_refusal','orders:request_cancel'])
        from unnest(array['sales_agent','support']) x
      union all select x, 'customers:read_phone_masked' from unnest(array['finance','warehouse','warehouse_supervisor']) x
      union all select 'finance', unnest(array['supplier_bills:review','supplier_payments:record'])
      -- Sales and support together, without cancelling on their own.
      union all select 'customer_service', unnest(array['shipments:read','catalog:read','inventory:read','orders:read',
        'orders:create','orders:update','orders:record_refusal','orders:request_cancel','customers:read','customers:read_pii',
        'customers:update','carts:read_contacts','payments:read','refunds:request','reports:read'])
      -- Reviews and approves other people's requests; cancels nothing on its own.
      union all select 'supervisor', unnest(array['shipments:read','catalog:read','inventory:read','orders:read',
        'orders:create','orders:update','orders:record_refusal','orders:request_cancel','orders:approve_cancel','customers:read',
        'customers:read_pii','customers:update','carts:read_contacts','payments:read','refunds:request','reports:read'])
      union all select 'finance_manager', unnest(array['catalog:export','inventory:read','inventory:export','orders:read',
        'orders:export','customers:read','customers:read_phone_masked','payments:read','payments:record','refunds:request',
        'refunds:approve','purchasing:read','reports:read','reports:finance','audit:read',
        'supplier_bills:approve','supplier_payments:record'])
      union all select 'procurement', unnest(array['catalog:read','warehouses:read','inventory:read','purchasing:read',
        'purchasing:manage','supplier_bills:submit'])
    ) k on k.role = r.name
   where r.organization_id = p_org and r.is_system
  on conflict do nothing;
end $$;
revoke all on function seed_approved_access(uuid) from public, anon, authenticated, ops_app;

create or replace function trg_seed_org_roles()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform seed_org_roles(new.id);
  perform seed_approved_access(new.id);
  return new;
end $$;

select seed_approved_access(id) from organizations;

-- Switches a business. Only its owner, or the server itself.
-- Sales keep every other right; under the approved policy they ask instead of
-- cancelling; going back returns it. Keys of programs get the new names of what
-- they can already read, so nothing stops by surprise; they may record a
-- customer's refusal or ask, but no longer cancel. The added names stay after
-- going back and count for nothing there.
create or replace function set_access_policy(p_org uuid, p_policy text)
returns void language plpgsql security definer set search_path = public as $$
declare v_from text;
begin
  if p_policy is null or p_policy not in ('current', 'approved') then
    raise exception 'unknown access policy' using errcode = '22023';
  end if;
  if not app_is_privileged_context() and not app_has_perm(p_org, 'roles:manage') then
    raise exception 'only the owner may change the access policy' using errcode = '42501';
  end if;
  select access_policy into v_from from organizations where id = p_org for update;
  if v_from is null or v_from = p_policy then return; end if;
  -- Under the old rules the new roles would reach further than they say.
  if p_policy = 'current' and exists (
       select 1 from memberships m join roles r on r.organization_id = m.organization_id and r.name = m.role
        where m.organization_id = p_org and m.active and r.approved_only) then
    raise exception 'people_on_new_roles' using errcode = 'P0001';
  end if;
  perform set_config('app.bootstrap', 'on', true);
  if p_policy = 'approved' then
    delete from role_permissions rp using roles r
     where r.id = rp.role_id and r.organization_id = p_org and r.name = 'sales_agent' and r.is_system
       and rp.permission_key = 'orders:cancel';
    update api_keys k set scopes = k.scopes || x.add
      from (select a.id, jsonb_agg(s.scope) as add
              from api_keys a cross join unnest(array['customers:phones','customers:export','orders:export','carts:contacts','orders:record_refusal','orders:request_cancel','supplier_bills:submit']) s(scope)
             where a.organization_id = p_org and a.revoked_at is null and not a.scopes ? s.scope
               and (case s.scope when 'orders:export' then a.scopes ? 'orders:read' when 'carts:contacts' then a.scopes ? 'orders:read'
                    when 'orders:record_refusal' then a.scopes ? 'orders:write' when 'orders:request_cancel' then a.scopes ? 'orders:write'
                    when 'supplier_bills:submit' then a.scopes ? 'finance:write'
                    else a.scopes ? 'customers:read' or (s.scope = 'customers:phones' and a.scopes ? 'orders:read') end)
             group by a.id) x
     where k.id = x.id;
  else
    insert into role_permissions (organization_id, role_id, permission_key)
    select p_org, id, 'orders:cancel' from roles where organization_id = p_org and name = 'sales_agent' and is_system
    on conflict do nothing;
  end if;
  update organizations set access_policy = p_policy where id = p_org;
  perform set_config('app.bootstrap', '', true);
end $$;
revoke all on function set_access_policy(uuid, text) from public, anon, authenticated;
grant execute on function set_access_policy(uuid, text) to ops_app;

create or replace function trg_access_policy_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.access_policy is distinct from old.access_policy and not app_is_privileged_context() then
    raise exception 'the access policy changes only through set_access_policy' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists organizations_access_policy_guard on organizations;
create trigger organizations_access_policy_guard before update of access_policy on organizations
  for each row execute function trg_access_policy_guard();

-- Who may manage whom: as before while the business is on 'current'. The new
-- keys must not stop a manager from managing the people they manage today.
create or replace function app_covers_role(p_org uuid, p_role text)
returns boolean language sql stable security definer set search_path = public as $$
  select (app_has_perm(p_org, 'roles:manage')
          or not coalesce((select approved_only from roles where organization_id = p_org and name = p_role), false))
     and not exists (
           select 1 from roles r join role_permissions rp on rp.role_id = r.id
           where r.organization_id = p_org and r.name = p_role
             and not app_has_perm(p_org, rp.permission_key)
             and not (rp.permission_key in ('customers:read_phone_masked', 'customers:export', 'carts:read_contacts',
                        'orders:record_refusal', 'orders:request_cancel', 'orders:approve_cancel', 'supplier_bills:submit',
                        'supplier_bills:review', 'supplier_bills:approve', 'supplier_bills:override', 'supplier_payments:record')
                      and (select access_policy from organizations where id = p_org) = 'current'))
     and (not coalesce((select all_locations from roles
                        where organization_id = p_org and name = p_role), false)
          or exists (select 1 from memberships m
                     join roles r on r.organization_id = m.organization_id and r.name = m.role
                     where m.user_id = auth.uid() and m.organization_id = p_org
                       and m.active and r.all_locations));
$$;

-- A role of the approved rules is given only where they count, and a role that
-- was switched off to nobody. For everyone, also programs and the server.
create or replace function trg_memberships_role_offered()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_only boolean; v_policy text;
begin
  if not new.active then return new; end if;
  if tg_op = 'UPDATE' and new.role is not distinct from old.role and old.active then return new; end if;
  select approved_only into v_only from roles where organization_id = new.organization_id and name = new.role for share;
  if v_only then
    select access_policy into v_policy from organizations where id = new.organization_id for share;
    if v_policy is distinct from 'approved' then
      raise exception 'role_needs_approved_policy' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
revoke all on function trg_memberships_role_offered() from public, anon, authenticated, ops_app;
drop trigger if exists memberships_role_offered on memberships;
create trigger memberships_role_offered before insert or update of role, active on memberships
  for each row execute function trg_memberships_role_offered();

-- ---- Cancellations -----------------------------------------------------------
-- One row for every wish to cancel, from the word of the customer or a person
-- here to what really happened. The order itself is cancelled only from an
-- 'authorized' row. Used under the approved policy.
create table if not exists order_cancellations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  kind text not null check (kind in ('refusal', 'request')),
  source text not null check (source in ('call', 'message', 'console', 'duplicate', 'program')),
  source_ref text,
  reason text not null,
  note text,
  actor_type text check (actor_type in ('user', 'api_key')),
  actor_id uuid,
  status text not null check (status in ('waiting_approval', 'blocked', 'authorized', 'done', 'rejected', 'withdrawn')),
  blockers text[] not null default '{}',
  approval_id uuid references approval_requests(id) on delete set null,
  payment_disposition text check (payment_disposition in ('refunded', 'not_paid')),
  payment_reference text,
  payment_by uuid,
  payment_at timestamptz,
  closed_reason text,
  closed_by uuid,
  created_at timestamptz not null default now(),
  authorized_at timestamptz,
  closed_at timestamptz,
  check ((payment_disposition is null) = (payment_reference is null))
);
create unique index if not exists order_cancellations_one_open on order_cancellations (organization_id, order_id)
  where status in ('waiting_approval', 'blocked', 'authorized');
create index if not exists order_cancellations_list on order_cancellations (organization_id, created_at desc);
alter table order_cancellations enable row level security;
drop policy if exists order_cancellations_read on order_cancellations;
create policy order_cancellations_read on order_cancellations for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists order_cancellations_insert on order_cancellations;
create policy order_cancellations_insert on order_cancellations for insert
  with check (organization_id = any ((select app_perm_orgs('orders:record_refusal'))::uuid[])
           or organization_id = any ((select app_perm_orgs('orders:request_cancel'))::uuid[]));
drop policy if exists order_cancellations_update on order_cancellations;
create policy order_cancellations_update on order_cancellations for update
  using (organization_id = any ((select app_perm_orgs('orders:record_refusal'))::uuid[])
      or organization_id = any ((select app_perm_orgs('orders:request_cancel'))::uuid[])
      or organization_id = any ((select app_perm_orgs('orders:approve_cancel'))::uuid[])
      or organization_id = any ((select app_perm_orgs('refunds:approve'))::uuid[]));
revoke all on order_cancellations from public, anon, authenticated, ops_app;
grant select, insert, update on order_cancellations to ops_app;

-- The database's own check, behind the service's.
create or replace function trg_cancellation_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is null then return new; end if;
  if new.status = 'authorized' and (tg_op = 'INSERT' or old.status <> 'authorized')
     and not app_has_perm(new.organization_id, 'orders:cancel')
     and not app_has_perm(new.organization_id, 'orders:approve_cancel')
     and not (app_has_perm(new.organization_id, 'orders:record_refusal')
              and (new.kind = 'refusal' or exists (select 1 from approval_requests a where a.id = new.approval_id and a.status = 'approved'))) then
    raise exception 'this cancellation needs an approval' using errcode = '42501';
  end if;
  if new.payment_disposition is not null and (tg_op = 'INSERT' or old.payment_disposition is distinct from new.payment_disposition)
     and not app_has_perm(new.organization_id, 'refunds:approve') then
    raise exception 'only who approves refunds may settle the money' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists order_cancellations_guard on order_cancellations;
create trigger order_cancellations_guard before insert or update on order_cancellations
  for each row execute function trg_cancellation_guard();

create or replace function trg_orders_cancel_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is not null
     and (select access_policy from organizations where id = new.organization_id) = 'approved'
     and not exists (select 1 from order_cancellations where organization_id = new.organization_id and order_id = new.id and status = 'authorized') then
    raise exception 'this cancellation is not authorized' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists orders_cancel_guard on orders;
create trigger orders_cancel_guard before update of status on orders for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled') execute function trg_orders_cancel_guard();

-- However the order was cancelled (also in Shopify), nothing about it stays open.
create or replace function trg_orders_cancel_done()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update approval_requests a set status = 'cancelled', decided_at = now()
    from order_cancellations c
   where c.organization_id = new.organization_id and c.order_id = new.id and c.status = 'waiting_approval'
     and a.id = c.approval_id and a.status = 'pending';
  update order_cancellations set status = 'done', closed_at = now(), blockers = '{}',
         closed_reason = case when status = 'authorized' then null else 'cancelled_elsewhere' end
   where organization_id = new.organization_id and order_id = new.id and status in ('waiting_approval', 'blocked', 'authorized');
  return null;
end $$;
drop trigger if exists orders_cancel_done on orders;
create trigger orders_cancel_done after update of status on orders for each row
  when (new.status = 'cancelled' and old.status is distinct from 'cancelled') execute function trg_orders_cancel_done();
revoke all on function trg_access_policy_guard(), trg_cancellation_guard(), trg_orders_cancel_guard(), trg_orders_cancel_done()
  from public, anon, authenticated, ops_app;

-- Support may ask too; only for this kind. Other kinds keep their rules.
drop policy if exists approval_requests_cancel_insert on approval_requests;
create policy approval_requests_cancel_insert on approval_requests for insert
  with check (kind = 'order.cancel' and organization_id = any ((select app_perm_orgs('orders:request_cancel'))::uuid[]));

-- Who approves cancellations decides that kind, and only that kind, without
-- the right to edit orders.
drop policy if exists approval_requests_cancel_update on approval_requests;
create policy approval_requests_cancel_update on approval_requests for update
  using (kind = 'order.cancel' and organization_id = any ((select app_perm_orgs('orders:approve_cancel'))::uuid[]))
  with check (kind = 'order.cancel' and organization_id = any ((select app_perm_orgs('orders:approve_cancel'))::uuid[]));

-- ---- Supplier bills in steps -------------------------------------------------
-- A bill waits here until it is approved; only then is it written on the
-- supplier's account. Used under the approved policy.
create table if not exists supplier_bill_drafts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  supplier_id uuid not null references suppliers(id) on delete cascade,
  document_number text not null,
  total_minor bigint not null check (total_minor > 0),
  body jsonb not null,
  status text not null default 'submitted' check (status in ('submitted', 'reviewed', 'approved', 'returned')),
  submitted_by uuid,
  submitted_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  override_reason text,
  entry_id uuid references supplier_entries(id) on delete set null,
  request_key text
);
create unique index if not exists supplier_bill_drafts_number on supplier_bill_drafts (organization_id, supplier_id, lower(document_number))
  where status in ('submitted', 'reviewed');
create unique index if not exists supplier_bill_drafts_key on supplier_bill_drafts (organization_id, request_key) where request_key is not null;
create index if not exists supplier_bill_drafts_entry on supplier_bill_drafts (entry_id);
alter table supplier_bill_drafts enable row level security;
drop policy if exists supplier_bill_drafts_read on supplier_bill_drafts;
create policy supplier_bill_drafts_read on supplier_bill_drafts for select
  using (organization_id = any ((select app_perm_orgs('supplier_bills:submit'))::uuid[])
      or organization_id = any ((select app_perm_orgs('reports:finance'))::uuid[]));
drop policy if exists supplier_bill_drafts_insert on supplier_bill_drafts;
create policy supplier_bill_drafts_insert on supplier_bill_drafts for insert
  with check (status = 'submitted' and organization_id = any ((select app_perm_orgs('supplier_bills:submit'))::uuid[]));
drop policy if exists supplier_bill_drafts_update on supplier_bill_drafts;
create policy supplier_bill_drafts_update on supplier_bill_drafts for update
  using (organization_id = any ((select app_perm_orgs('supplier_bills:review'))::uuid[])
      or organization_id = any ((select app_perm_orgs('supplier_bills:approve'))::uuid[]));
revoke all on supplier_bill_drafts from public, anon, authenticated, ops_app;
grant select, insert, update on supplier_bill_drafts to ops_app;
