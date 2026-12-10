-- Shopify order history is read newest first, a chunk per sync; where the
-- walk stopped is kept here so the next sync goes further back.
alter table shopify_connections
  add column if not exists orders_history_before timestamptz,
  add column if not exists orders_history_done boolean not null default false;

-- Restart the walk once: it also gives orders imported earlier their real
-- Shopify order date (they were dated when SATURN imported them).
update shopify_connections
   set orders_history_before = null, orders_history_done = false;

-- Orders whose stored webhook carries the order date get it right away.
update orders o
   set created_at = least((i.payload->>'created_at')::timestamptz, now())
  from shopify_order_imports i
 where i.organization_id = o.organization_id
   and i.order_id = o.id
   and i.status = 'imported'
   and i.payload->>'created_at' ~ '^\d{4}-\d{2}-\d{2}T'
   and o.created_at <> least((i.payload->>'created_at')::timestamptz, now());

-- The orders list and its counts read one date window at a time.
create index if not exists orders_tenant_created_idx
  on orders (organization_id, created_at desc, id desc);
