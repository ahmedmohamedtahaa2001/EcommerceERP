-- =============================================================================
-- Security fixes for 20261118000000_clean_rbac_schema.sql (audit 2026-11-18).
-- See audit/05-gaps.md, section "Supabase migration".
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Internal functions must not be callable from the API.
--    Postgres grants EXECUTE to PUBLIC by default, so revoke from PUBLIC too.
-- -----------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;

-- Only these are part of the client-facing API.
grant execute on function app_is_member(uuid)            to authenticated;
grant execute on function app_has_perm(uuid, text)       to authenticated;
grant execute on function app_can_location(uuid, uuid)   to authenticated;
grant execute on function post_stock_movement(uuid, uuid, uuid, stock_bucket, integer, text, text, uuid) to authenticated;
grant execute on function create_transfer(uuid, uuid, uuid, jsonb, text) to authenticated;
grant execute on function dispatch_transfer(uuid, uuid)  to authenticated;
grant execute on function receive_transfer(uuid, uuid, jsonb) to authenticated;
-- _bump_balance, seed_org_roles, trg_seed_org_roles stay internal.

-- Future objects: no automatic access for anon or PUBLIC.
alter default privileges in schema public revoke execute on functions from public, anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;

-- Tables written only by security definer functions: no direct writes.
revoke insert, update, delete on stock_balances, stock_movements, stock_reservations,
  stock_transfers, stock_transfer_lines, audit_logs, outbox_events, order_number_counters
  from authenticated;
revoke usage on all sequences in schema public from authenticated;

-- -----------------------------------------------------------------------------
-- 2. Block privilege escalation through users:manage and roles:manage.
--    Rule: you can only grant what you already hold, and you can't change your own role.
--    Bypassed for the service role (auth.uid() is null) and for bootstrap.
-- -----------------------------------------------------------------------------
create or replace function app_is_privileged_context()
returns boolean language sql stable as $$
  select auth.uid() is null or coalesce(current_setting('app.bootstrap', true), '') = 'on';
$$;
revoke execute on function app_is_privileged_context() from public, anon, authenticated;

create or replace function trg_users_guard_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.role_id is not distinct from old.role_id then
    return new;
  end if;
  if new.id = auth.uid() then
    raise exception 'cannot_change_own_role' using errcode = '42501';
  end if;
  if exists (
    select 1 from role_permissions rp
    where rp.role_id = new.role_id
      and not app_has_perm(new.organization_id, rp.permission_key)
  ) then
    raise exception 'cannot_grant_role_above_own_permissions' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function trg_users_guard_role() from public, anon, authenticated;

create trigger users_guard_role
before insert or update of role_id on users
for each row execute function trg_users_guard_role();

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
  if tg_op in ('INSERT','UPDATE')
     and not app_has_perm(new.organization_id, new.permission_key) then
    raise exception 'cannot_grant_permission_you_lack' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function trg_role_permissions_guard() from public, anon, authenticated;

create trigger role_permissions_guard
before insert or update or delete on role_permissions
for each row execute function trg_role_permissions_guard();

-- System roles can't be edited or deleted by tenants.
create or replace function trg_roles_guard_system()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return coalesce(new, old);
  end if;
  if (tg_op = 'INSERT' and new.is_system)
     or (tg_op in ('UPDATE','DELETE') and old.is_system) then
    raise exception 'system_role_is_read_only' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function trg_roles_guard_system() from public, anon, authenticated;

create trigger roles_guard_system
before insert or update or delete on roles
for each row execute function trg_roles_guard_system();

-- role_permissions rows are removed when a custom role changes.
grant delete on role_permissions to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Bootstrap: a signed-in user with no organization creates one and becomes org_admin.
-- -----------------------------------------------------------------------------
create or replace function bootstrap_organization(p_name text, p_slug text, p_full_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_role uuid;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  if exists (select 1 from users where id = auth.uid()) then
    raise exception 'already_in_organization' using errcode = '42501';
  end if;

  perform set_config('app.bootstrap', 'on', true);   -- transaction-local

  insert into organizations (name, slug) values (p_name, p_slug) returning id into v_org;
  select id into v_role from roles where organization_id = v_org and name = 'org_admin';
  insert into users (id, organization_id, role_id, full_name)
  values (auth.uid(), v_org, v_role, p_full_name);

  insert into audit_logs (organization_id, actor_user_id, action, object_type, object_id, after)
  values (v_org, auth.uid(), 'organizations:bootstrap', 'organization', v_org,
          jsonb_build_object('name', p_name, 'slug', p_slug));

  perform set_config('app.bootstrap', 'off', true);
  return v_org;
end $$;
revoke execute on function bootstrap_organization(text, text, text) from public, anon;
grant execute on function bootstrap_organization(text, text, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. Location scope on order creation.
-- -----------------------------------------------------------------------------
drop policy if exists orders_insert on orders;
create policy orders_insert on orders for insert
  with check (app_has_perm(organization_id, 'orders:create')
              and (location_id is null or app_can_location(organization_id, location_id)));

drop policy if exists order_items_insert on order_items;
create policy order_items_insert on order_items for insert
  with check (app_has_perm(organization_id, 'orders:create')
              and exists (select 1 from orders o
                          where o.id = order_id
                            and (o.location_id is null
                                 or app_can_location(o.organization_id, o.location_id))));

drop policy if exists order_items_select on order_items;
create policy order_items_select on order_items for select
  using (app_has_perm(organization_id, 'orders:read')
         and exists (select 1 from orders o
                     where o.id = order_id
                       and (o.location_id is null
                            or app_can_location(o.organization_id, o.location_id))));

-- -----------------------------------------------------------------------------
-- 5. updated_at maintenance.
-- -----------------------------------------------------------------------------
create or replace function trg_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke execute on function trg_set_updated_at() from public, anon, authenticated;

create trigger users_updated_at     before update on users     for each row execute function trg_set_updated_at();
create trigger products_updated_at  before update on products  for each row execute function trg_set_updated_at();
create trigger customers_updated_at before update on customers for each row execute function trg_set_updated_at();
create trigger orders_updated_at    before update on orders    for each row execute function trg_set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. Indexes for foreign keys and the RLS helper lookups.
-- -----------------------------------------------------------------------------
create index users_org_active_idx            on users (organization_id, active);
create index users_role_idx                  on users (role_id);
create index role_permissions_role_perm_idx  on role_permissions (role_id, permission_key);
create index user_locations_user_idx         on user_locations (user_id, location_id);
create index products_org_idx                on products (organization_id, created_at desc);
create index variants_product_idx            on variants (product_id);
create index bins_location_idx               on bins (location_id);
create index stock_movements_org_created_idx on stock_movements (organization_id, created_at desc);
create index stock_movements_variant_loc_idx on stock_movements (variant_id, location_id);
create index stock_movements_ref_idx         on stock_movements (reference_type, reference_id);
create index stock_balances_location_idx     on stock_balances (location_id);
create index stock_reservations_item_idx     on stock_reservations (order_item_id);
create index stock_transfers_org_status_idx  on stock_transfers (organization_id, status);
create index addresses_customer_idx          on addresses (customer_id);
create index orders_org_status_created_idx   on orders (organization_id, status, created_at desc);
create index orders_customer_idx             on orders (customer_id);
create index orders_location_idx             on orders (location_id);
create index order_items_order_idx           on order_items (order_id);
create index order_events_order_idx          on order_events (order_id, created_at);
create index payments_order_idx              on payments (order_id);
create index refunds_payment_idx             on refunds (payment_id);
create index audit_logs_org_created_idx      on audit_logs (organization_id, created_at desc);
create index audit_logs_object_idx           on audit_logs (object_type, object_id);
create index outbox_events_pending_idx       on outbox_events (created_at) where dispatched_at is null;
