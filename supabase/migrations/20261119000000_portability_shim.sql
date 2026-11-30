-- =============================================================================
-- Portability shim: lets the Operix schema run on any PostgreSQL 15+.
--
-- On Supabase every object below already exists, so each step is skipped.
-- On plain PostgreSQL it provides the small part of Supabase the schema uses:
--   * auth.uid(): the signed-in user's id, read from request.jwt.claims
--     (the API sets it per transaction, see ops-hub/apps/api/src/supabase/with-org.ts)
--   * the anon / authenticated roles, only so the REVOKEs below are valid
--     everywhere. The API never uses them: it runs user requests as ops_app.
-- =============================================================================

create extension if not exists pgcrypto;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  -- The role the API switches to for a signed-in user. RLS applies to it.
  if not exists (select 1 from pg_roles where rolname = 'ops_app') then
    create role ops_app nologin;
  end if;
end $$;

-- The connecting role must be able to `set local role ops_app`.
do $$
begin
  execute format('grant ops_app to %I', current_user);
exception when others then
  raise notice 'could not grant ops_app to %: %', current_user, sqlerrm;
end $$;

create schema if not exists auth;

do $$
begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'auth' and p.proname = 'uid'
  ) then
    execute $fn$
      create function auth.uid() returns uuid
      language sql stable as $body$
        select nullif(
          coalesce(
            nullif(current_setting('request.jwt.claim.sub', true), ''),
            nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
          ), ''
        )::uuid
      $body$
    $fn$;
  end if;
end $$;

grant usage on schema auth to ops_app;
grant execute on function auth.uid() to ops_app;
