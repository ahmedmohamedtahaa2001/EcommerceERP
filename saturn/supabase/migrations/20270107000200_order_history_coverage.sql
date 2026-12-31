-- What SATURN may say about a store's order history, and orders that were cut
-- at 100 items.
--
-- 1. Shopify gives an app only the last 60 days of orders unless it has the
--    scope read_all_orders (https://shopify.dev/docs/api/usage/access-scopes).
--    "orders_history_done" only means "Shopify had no older page". These
--    columns keep under which access that was, so the console can say it:
--      orders_history_finished_at  when the walk back ended (null: not yet,
--                                  or before this was kept)
--      orders_history_access       what Shopify let SATURN read then
--      orders_history_oldest_at    the oldest order date actually read
--    The table's grants, policies and link guard cover them unchanged: they
--    say nothing secret and hold no part of the link.
-- 2. Until now an order's items were read up to the first 100 only. Orders
--    that may have been cut are read again by their id. The stored list
--    leaves out removed items, so a cut order can show fewer than 100: from
--    50 on they are checked, which only reads Shopify.
--      lines_partial  SATURN's items may be cut: they are never sent to
--                     Shopify as an edit (it would remove the rest there)
--                     until Shopify's whole list was taken.
--
-- Additive only: old code ignores the new columns.
set local lock_timeout = '5s';

alter table shopify_connections
  add column if not exists orders_history_finished_at timestamptz,
  add column if not exists orders_history_access text,
  add column if not exists orders_history_oldest_at timestamptz;

alter table shopify_connections
  drop constraint if exists shopify_connections_history_access_check;
alter table shopify_connections
  add constraint shopify_connections_history_access_check
  check (orders_history_access is null or orders_history_access in ('all', 'last_60_days', 'unknown'));

-- Walks that ended before this was kept are never called complete. A token
-- known to lack read_all_orders: 60 days. Anything else: not known (with the
-- scope there now, the next sync walks back again and then knows).
update shopify_connections
   set orders_history_oldest_at = orders_history_before,
       orders_history_access = case
         when not orders_history_done then null
         when regexp_split_to_array(coalesce(token_scopes, ''), '[\s,]+') && array['read_orders', 'write_orders']
              and not regexp_split_to_array(coalesce(token_scopes, ''), '[\s,]+') @> array['read_all_orders']
           then 'last_60_days'
         else 'unknown' end
 where orders_history_access is null;

alter table shopify_order_imports
  add column if not exists lines_partial boolean not null default false;

update shopify_order_imports
   set lines_partial = true, facts_checked_at = null
 where status = 'imported' and not lines_partial
   and case when jsonb_typeof(payload -> 'line_items') = 'array' then jsonb_array_length(payload -> 'line_items') else 0 end >= 50;

-- Not imported yet: the copy kept may be cut, so it must not be the one tried
-- again. Marked like an incomplete read: the next try asks Shopify by id. The
-- rest (phone numbers) stays: cart reminders use it to see who has ordered.
-- The items read so far stay too, as "line_items_seen": nobody imports them, but
-- they are there if Shopify no longer gives the order.
-- Without "updated_at" any copy that arrives counts as newer.
update shopify_order_imports
   set error_code = 'shopify-order-incomplete',
       error_detail = 'This order may have been read only in part. It is read again from Shopify.',
       payload = (payload - 'updated_at') || jsonb_build_object('line_items', '[]'::jsonb, 'line_items_seen', payload -> 'line_items'),
       attempts = 1
 where status = 'failed'
   and case when jsonb_typeof(payload -> 'line_items') = 'array' then jsonb_array_length(payload -> 'line_items') else 0 end >= 50;
