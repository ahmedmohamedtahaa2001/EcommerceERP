-- When SATURN last asked Shopify whether an open order is still there. An order
-- deleted in the store sends no change the sync would read, so it is asked for.
set local lock_timeout = '5s';

alter table shopify_order_imports add column if not exists presence_checked_at timestamptz;
-- The store that last had this order: an order of a store linked before is not
-- "deleted" only because the new one does not know it. Null: not known yet.
alter table shopify_order_imports add column if not exists seen_in_shop text;
