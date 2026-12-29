-- The linked Shopify store's own currency, as Shopify last reported it
-- (`shop { currencyCode }`), and when. Prices and costs are sent to Shopify
-- only when it equals the business currency and the item's currency; a store
-- whose currency was never read gets no price pushes. Filled by saving the
-- link and by each product sync; nothing is backfilled.
set local lock_timeout = '5s';

alter table shopify_connections
  add column if not exists shop_currency text,
  add column if not exists shop_currency_seen_at timestamptz;

alter table shopify_connections
  drop constraint if exists shopify_connections_shop_currency_check;
alter table shopify_connections
  add constraint shopify_connections_shop_currency_check
  check (shop_currency is null or shop_currency ~ '^[A-Z]{3}$');

-- Every member may know which currency the linked store sells in (the business
-- currency follows it), though only owners may read the link itself.
-- Background work (no session user) is scoped by its caller.
create or replace function app_store_currency(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select c.shop_currency
    from shopify_connections c
   where c.organization_id = p_org
     and c.active
     and (app_session_user() is null or app_is_member(p_org))
$$;
revoke execute on function app_store_currency(uuid) from public;
grant execute on function app_store_currency(uuid) to ops_app;
