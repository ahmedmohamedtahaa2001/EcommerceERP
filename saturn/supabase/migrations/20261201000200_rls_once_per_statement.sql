-- Row-level security that checks permissions once per statement, not per row.
--
-- Every policy called app_has_any_perm(organization_id, …), app_has_perm,
-- app_is_member or app_can_location with a column argument. Postgres cannot
-- hoist such a call, so a 5 000-row list ran the 3-table permission join
-- 5 000 times. Policies now compare the column with an array computed by an
-- uncorrelated scalar subquery, which the planner evaluates once per
-- statement (an InitPlan):
--
--     app_has_any_perm(organization_id, '{a,b}')
--  →  (organization_id = any ((select app_any_perm_orgs('{a,b}'))::uuid[]))
--
-- (The ::uuid[] cast matters: without it `= any (select …)` is the
-- row-by-row subquery form, comparing uuid with uuid[].)
--
-- The decisions are unchanged: each array holds exactly the organizations
-- (or locations) for which the old boolean function returned true, and the
-- old functions stay for triggers, RPCs and any code that calls them.
--
-- New policies should use the array form directly, e.g.
--   using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]))

-- Organizations where the signed-in user is an active member.
create or replace function app_member_orgs()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(m.organization_id), '{}')
    from memberships m
   where m.user_id = auth.uid() and m.active;
$$;

-- Organizations where the user's role grants this permission.
create or replace function app_perm_orgs(p_perm text)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct m.organization_id), '{}')
    from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
    join role_permissions rp on rp.role_id = r.id
   where m.user_id = auth.uid() and m.active and rp.permission_key = p_perm;
$$;

-- Organizations where the user's role grants any of these permissions.
create or replace function app_any_perm_orgs(p_perms text[])
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct m.organization_id), '{}')
    from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
    join role_permissions rp on rp.role_id = r.id
   where m.user_id = auth.uid() and m.active and rp.permission_key = any (p_perms);
$$;

-- Organizations where the user's role sees every location.
create or replace function app_all_location_orgs()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(m.organization_id), '{}')
    from memberships m
    join roles r on r.organization_id = m.organization_id and r.name = m.role
   where m.user_id = auth.uid() and m.active and r.all_locations;
$$;

-- Locations assigned to the user (as app_can_location: in any organization).
create or replace function app_my_locations()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(ul.location_id), '{}')
    from user_locations ul
   where ul.user_id = auth.uid();
$$;

-- Same exposure as the boolean helpers: only the app role may call them.
revoke all on function app_member_orgs(), app_perm_orgs(text), app_any_perm_orgs(text[]),
                       app_all_location_orgs(), app_my_locations() from public;
grant execute on function app_member_orgs(), app_perm_orgs(text), app_any_perm_orgs(text[]),
                          app_all_location_orgs(), app_my_locations() to ops_app;

-- Rewrites one policy expression (as deparsed by Postgres) into the array form.
create or replace function pg_temp.rls_once(expr text) returns text language plpgsql as $$
declare
  ident constant text := '([a-z_]+(?:\.[a-z_]+)?)';
  perms constant text := '(ARRAY\[[^]]*\]|''[^'']*''::text\[\])';
begin
  if expr is null then
    return null;
  end if;
  -- Location scope first: it contains a member check of its own.
  expr := regexp_replace(expr,
    'app_can_location\(' || ident || ', ' || ident || '\)',
    '((\1 = ANY (((SELECT app_all_location_orgs()))::uuid[])) OR ((\1 = ANY (((SELECT app_member_orgs()))::uuid[])) AND (\2 = ANY (((SELECT app_my_locations()))::uuid[]))))',
    'g');
  expr := regexp_replace(expr,
    'app_has_any_perm\(' || ident || ', ' || perms || '\)',
    '(\1 = ANY (((SELECT app_any_perm_orgs(\2)))::uuid[]))', 'g');
  expr := regexp_replace(expr,
    'app_has_perm\(' || ident || ', (''[^'']*''::text)\)',
    '(\1 = ANY (((SELECT app_perm_orgs(\2)))::uuid[]))', 'g');
  expr := regexp_replace(expr,
    'app_is_member\(' || ident || '\)',
    '(\1 = ANY (((SELECT app_member_orgs()))::uuid[]))', 'g');
  return expr;
end $$;

do $$
declare
  p record;
  new_qual text;
  new_check text;
  stmt text;
begin
  for p in
    select tablename, policyname, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and coalesce(qual, '') || coalesce(with_check, '')
           ~ 'app_(has_perm|has_any_perm|is_member|can_location)\('
  loop
    new_qual := pg_temp.rls_once(p.qual);
    new_check := pg_temp.rls_once(p.with_check);
    if coalesce(new_qual, '') || coalesce(new_check, '')
       ~ 'app_(has_perm|has_any_perm|is_member|can_location)\(' then
      raise exception 'policy %.% has a permission call this migration cannot rewrite: % / %',
        p.tablename, p.policyname, new_qual, new_check;
    end if;
    stmt := format('alter policy %I on %I', p.policyname, p.tablename);
    if new_qual is not null then
      stmt := stmt || format(' using (%s)', new_qual);
    end if;
    if new_check is not null then
      stmt := stmt || format(' with check (%s)', new_check);
    end if;
    execute stmt;
  end loop;
end $$;
