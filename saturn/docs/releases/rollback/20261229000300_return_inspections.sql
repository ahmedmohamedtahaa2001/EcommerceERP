-- ROLLBACK of 20261229000300_return_inspections.sql
-- LOSES: every inspection decision, and which returns were refused parcels. Export return_inspections first.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261229000300_return_inspections.sql') then
    raise exception '20261229000300_return_inspections.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261229000300_return_inspections.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop table return_inspections;
alter table returns drop column kind;  -- its check goes with it

delete from operix_meta.applied_migrations where name = '20261229000300_return_inspections.sql';
commit;
