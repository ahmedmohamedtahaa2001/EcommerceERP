-- =============================================================================
-- Coworker display names. Screens that say "Sara is working on this" need the
-- holder's name, but users_read only shows other people to users:read
-- holders, so a sales agent saw "—". This returns just the display name of
-- members of the caller's own business, and only to someone who can read
-- orders. No email, phone or anything else leaves the users table.
-- =============================================================================
create or replace function app_member_name(p_org uuid, p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(u.full_name), ''), split_part(u.email, '@', 1))
    from users u
    join memberships m on m.user_id = u.id and m.organization_id = p_org
   where u.id = p_user
     and (app_is_privileged_context() or app_has_perm(p_org, 'orders:read'));
$$;

revoke all on function app_member_name(uuid, uuid) from public, anon, authenticated;
grant execute on function app_member_name(uuid, uuid) to ops_app;
