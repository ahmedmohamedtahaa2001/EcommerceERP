-- ROLLBACK of 20261228000100_lead_rotation.sql
-- LOSES: nothing stored. The turn stays in tenant_settings (leads.routing.last).
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261228000100_lead_rotation.sql') then
    raise exception '20261228000100_lead_rotation.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261228000100_lead_rotation.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop function app_next_lead_agent(uuid);

delete from operix_meta.applied_migrations where name = '20261228000100_lead_rotation.sql';
commit;
