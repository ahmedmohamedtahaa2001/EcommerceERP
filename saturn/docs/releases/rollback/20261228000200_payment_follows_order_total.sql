-- ROLLBACK of 20261228000200_payment_follows_order_total.sql
-- LOSES: open payments stop following the order total. Amounts it already moved stay.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261228000200_payment_follows_order_total.sql') then
    raise exception '20261228000200_payment_follows_order_total.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261228000200_payment_follows_order_total.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop trigger trg_payment_follows_total on orders;
drop function trg_payment_follows_total();

delete from operix_meta.applied_migrations where name = '20261228000200_payment_follows_order_total.sql';
commit;
