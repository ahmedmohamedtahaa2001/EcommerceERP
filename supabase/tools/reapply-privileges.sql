-- =============================================================================
-- Re-applies the Operix privileges (section 8 of 20261119000200_operix_rbac.sql).
-- Run after restoring a dump taken with --no-privileges onto any PostgreSQL;
-- safe to run more than once. Requires the portability shim (roles) first.
-- =============================================================================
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
