-- Bosta's Shopify app marks a fulfillment "Failed delivery" when the parcel
-- did not reach the customer; SATURN now tracks that Shopify state too.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.shopify_order_imports'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%shopify_status%'
  loop
    execute format('alter table public.shopify_order_imports drop constraint %I', c);
  end loop;
end $$;

alter table public.shopify_order_imports
  add constraint shopify_order_imports_shopify_status_check
  check (shopify_status in ('open', 'fulfilled', 'delivered', 'returned', 'cancelled'));

-- Read every order once more so failed deliveries, Shopify's totals and
-- dates reach the orders already in SATURN.
update shopify_connections
   set orders_history_before = null, orders_history_done = false;
