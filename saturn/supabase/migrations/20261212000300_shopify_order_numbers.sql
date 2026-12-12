-- Orders imported from Shopify carry Shopify's own number ("#1001") as
-- their SATURN order number instead of an OP- number. The old OP- number is
-- kept in previous_order_number so Bosta references, search and anything
-- people wrote down still find the order.
alter table orders add column if not exists previous_order_number text;

create index if not exists orders_previous_order_number_idx
  on orders (organization_id, previous_order_number)
  where previous_order_number is not null;

with named as (
  select distinct on (i.organization_id, i.order_id)
         i.organization_id, i.order_id, btrim(i.shopify_order_name) as shopify_name
    from shopify_order_imports i
   where i.order_id is not null
     and nullif(btrim(i.shopify_order_name), '') is not null
   order by i.organization_id, i.order_id, i.received_at desc
),
-- One order per Shopify number per business (the unique index allows no more).
ranked as (
  select n.*, row_number() over (partition by n.organization_id, n.shopify_name order by o.created_at) as rn
    from named n
    join orders o on o.organization_id = n.organization_id and o.id = n.order_id
)
update orders o
   set previous_order_number = o.order_number,
       order_number = r.shopify_name
  from ranked r
 where r.rn = 1
   and o.organization_id = r.organization_id
   and o.id = r.order_id
   and o.order_number like 'OP-%'
   and not exists (
     select 1 from orders x
      where x.organization_id = o.organization_id and x.order_number = r.shopify_name
   );
