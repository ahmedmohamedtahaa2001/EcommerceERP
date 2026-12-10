-- Bosta deliveries are read newest first; older pages a chunk per sync.
-- Where the walk stopped is kept here so the next sync goes further back.
alter table bosta_connections
  add column if not exists history_page integer not null default 1,
  add column if not exists history_done boolean not null default false;

-- Walk Shopify order history once more: orders already in SATURN now take
-- Shopify's own money (discounts, shipping, tax, refunds), and orders that
-- were refused (no shipping address, malformed phone) are imported.
update shopify_connections
   set orders_history_before = null, orders_history_done = false;
