-- ROLLBACK of 20261228000400_release_order_stock.sql
-- LOSES: nothing. The old code never calls this function.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261228000400_release_order_stock.sql') then
    raise exception '20261228000400_release_order_stock.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261228000400_release_order_stock.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop function app_release_order_reservations(uuid, uuid, text, uuid);

delete from operix_meta.applied_migrations where name = '20261228000400_release_order_stock.sql';
commit;
