-- Order timeline and cancelled-order totals.
--
-- 1. The "placed" step of each order's timeline takes the order's own date
--    (Shopify's placing time), not the moment SATURN imported it.
-- 2. Imported orders the sync moved (cancelled, shipped, delivered, returned)
--    and cancelled orders whose total fell to 0 are read from Shopify again
--    by the next sync: their timeline events take Shopify's real times and
--    cancelled orders keep their original order value. Read-only for Shopify.

update order_events e
   set created_at = o.created_at
  from orders o
 where e.order_id = o.id
   and e.organization_id = o.organization_id
   and e.from_status is null
   and e.to_status = 'pending'
   and e.created_at is distinct from o.created_at;

update shopify_order_imports i
   set facts_checked_at = null
 where i.status = 'imported'
   and i.order_id is not null
   and i.facts_checked_at is not null
   and (
     exists (select 1 from order_events e
              where e.order_id = i.order_id
                and e.note like 'Synced from Shopify%')
     or exists (select 1 from orders o
                 where o.id = i.order_id
                   and o.status = 'cancelled'
                   and o.total_minor = 0)
   );
