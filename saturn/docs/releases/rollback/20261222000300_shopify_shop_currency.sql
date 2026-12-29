-- ROLLBACK of 20261222000300_shopify_shop_currency.sql
-- LOSES: the store currency last read from Shopify; a product sync reads it again.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261222000300_shopify_shop_currency.sql') then
    raise exception '20261222000300_shopify_shop_currency.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261222000300_shopify_shop_currency.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop function app_store_currency(uuid);
alter table shopify_connections drop column shop_currency, drop column shop_currency_seen_at;

delete from operix_meta.applied_migrations where name = '20261222000300_shopify_shop_currency.sql';
commit;
