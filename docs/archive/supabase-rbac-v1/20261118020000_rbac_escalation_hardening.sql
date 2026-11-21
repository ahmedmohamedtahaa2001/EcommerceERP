-- =============================================================================
-- Escalation hardening after review of 20261118010000_rbac_security_fixes.sql.
-- Closes: id/org rewrite on users, admin deactivation and lockout, location-scope
-- escalation, system-role stripping via role_permissions UPDATE, is_system flip.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. users: only safe columns are updatable by clients.
-- -----------------------------------------------------------------------------
revoke update on users from authenticated;
grant update (full_name, job_title, phone_e164, locale, role_id, active, last_login_at)
  on users to authenticated;

-- True when the caller holds every permission of p_role, and all_locations if p_role has it.
create or replace function app_covers_role(p_org uuid, p_role uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (
           select 1 from role_permissions rp
           where rp.role_id = p_role and not app_has_perm(p_org, rp.permission_key))
     and (not (select all_locations from roles where id = p_role)
          or exists (select 1 from users u join roles r on r.id = u.role_id
                     where u.id = auth.uid() and u.organization_id = p_org
                       and u.active and r.all_locations));
$$;
revoke execute on function app_covers_role(uuid, uuid) from public, anon, authenticated;

create or replace function trg_users_guard_role()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_is_privileged_context() then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.id <> old.id or new.organization_id <> old.organization_id then
      raise exception 'immutable_identity' using errcode = '42501';
    end if;
    if new.role_id is not distinct from old.role_id
       and new.active is not distinct from old.active then
      return new;   -- profile-only change
    end if;
    if new.id = auth.uid() then
      raise exception 'cannot_change_own_role_or_status' using errcode = '42501';
    end if;
    -- Caller must outrank the target's current role to change it or deactivate them.
    if not app_covers_role(old.organization_id, old.role_id) then
      raise exception 'cannot_manage_user_above_own_permissions' using errcode = '42501';
    end if;
  end if;

  if tg_op = 'INSERT' and new.id = auth.uid() then
    raise exception 'cannot_add_self' using errcode = '42501';
  end if;

  if not app_covers_role(new.organization_id, new.role_id) then
    raise exception 'cannot_grant_role_above_own_permissions' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists users_guard_role on users;
create trigger users_guard_role
before insert or update on users
for each row execute function trg_users_guard_role();

-- -----------------------------------------------------------------------------
-- 2. An organization always keeps at least one active org_admin.
-- -----------------------------------------------------------------------------
create or replace function trg_users_keep_admin()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_org uuid := coalesce(old.organization_id, new.organization_id);
begin
  -- Organization itself being deleted: nothing to protect.
  if not exists (select 1 from organizations where id = v_org) then
    return null;
  end if;
  if not exists (
    select 1 from users u join roles r on r.id = u.role_id
    where u.organization_id = v_org and u.active and r.name = 'org_admin' and r.is_system
  ) then
    raise exception 'organization_needs_an_active_admin' using errcode = '42501';
  end if;
  return null;
end $$;
revoke execute on function trg_users_keep_admin() from public, anon, authenticated;

create constraint trigger users_keep_admin
after update or delete on users
deferrable initially deferred
for each row execute function trg_users_keep_admin();

-- -----------------------------------------------------------------------------
-- 3. Location assignments: only for locations you can reach yourself, never to yourself.
-- -----------------------------------------------------------------------------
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
revoke execute on function trg_user_locations_guard() from public, anon, authenticated;

create trigger user_locations_guard
before insert or update or delete on user_locations
for each row execute function trg_user_locations_guard();

-- -----------------------------------------------------------------------------
-- 4. roles: no is_system flip, no all_locations unless the caller has it.
-- -----------------------------------------------------------------------------
create or replace function trg_roles_guard_system()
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
       select 1 from users u join roles r on r.id = u.role_id
       where u.id = auth.uid() and u.organization_id = new.organization_id
         and u.active and r.all_locations) then
    raise exception 'cannot_grant_all_locations' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;

-- -----------------------------------------------------------------------------
-- 5. role_permissions: insert and delete only. UPDATE could move rows off a system role.
-- -----------------------------------------------------------------------------
revoke update on role_permissions from authenticated;
