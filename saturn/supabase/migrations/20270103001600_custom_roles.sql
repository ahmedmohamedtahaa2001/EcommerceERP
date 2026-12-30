-- Roles the owner makes (G23). They are rows like the system roles, with their
-- own list of rights, and always belong to the approved rules (approved_only).
-- Nothing here changes a system role, a person's role or anyone's access.
-- Rights added by a later release never reach these roles by themselves: seeds
-- only touch roles with is_system.
-- Going back: move people off custom roles, delete those roles, drop the columns.
-- Design: madar-rea/modules/team-roles/saturn-design.md

set local lock_timeout = '5s';

alter table roles add column if not exists active boolean not null default true;
alter table roles add column if not exists description text;
alter table roles add column if not exists version integer not null default 1;
alter table roles add column if not exists updated_at timestamptz not null default now();
alter table roles drop constraint if exists roles_system_stays_active;
alter table roles add constraint roles_system_stays_active check (active or not is_system);

-- Rights that stay with the system roles that have them: managing roles, the
-- owner's exception on bills, settings (they make API keys), and cancelling
-- without a request, which only owner and manager do.
alter table permissions add column if not exists in_custom_roles boolean not null default true;
update permissions set in_custom_roles = false
 where key in ('roles:manage', 'supplier_bills:override', 'settings:manage', 'orders:cancel');

create or replace function trg_custom_roles()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.is_system then return new; end if;
  if tg_op = 'INSERT' then
    new.approved_only := true;
    if new.name !~ '^custom_[0-9a-f]{12}$' then
      raise exception 'custom_role_key' using errcode = '22023';
    end if;
    return new;
  end if;
  if new.name is distinct from old.name or new.organization_id is distinct from old.organization_id
     or new.approved_only is distinct from old.approved_only then
    raise exception 'custom_role_key' using errcode = '22023';
  end if;
  if old.active and not new.active and exists (
       select 1 from memberships where organization_id = new.organization_id and role = new.name and active) then
    raise exception 'role_in_use' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists roles_custom on roles;
create trigger roles_custom before insert or update on roles for each row execute function trg_custom_roles();

create or replace function trg_custom_role_rights()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from roles where id = new.role_id and not is_system)
     and exists (select 1 from permissions where key = new.permission_key and not in_custom_roles) then
    raise exception 'right_not_for_custom_roles' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists role_permissions_custom on role_permissions;
create trigger role_permissions_custom before insert or update on role_permissions
  for each row execute function trg_custom_role_rights();
-- The older guard looks at rows added and removed, not at rows changed.
revoke update on role_permissions from ops_app;

create or replace function trg_memberships_role_offered()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_only boolean; v_on boolean; v_policy text;
begin
  if not new.active then return new; end if;
  if tg_op = 'UPDATE' and new.role is not distinct from old.role and old.active then return new; end if;
  -- Held until the end, so the role can't be switched off in between.
  select approved_only, active into v_only, v_on from roles where organization_id = new.organization_id and name = new.role for share;
  if not v_on then
    raise exception 'role_switched_off' using errcode = 'P0001';
  end if;
  if v_only then
    select access_policy into v_policy from organizations where id = new.organization_id for share;
    if v_policy is distinct from 'approved' then
      raise exception 'role_needs_approved_policy' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
revoke all on function trg_custom_roles(), trg_custom_role_rights(), trg_memberships_role_offered()
  from public, anon, authenticated, ops_app;
