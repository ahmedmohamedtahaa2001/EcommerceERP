-- One-time repair of the amounts saved before 20261228000200: an uncollected
-- payment takes its order's total. Only the amount changes, only where it is
-- wrong; orders, collected payments and settled orders are left alone.
update payments p
   set amount_minor = o.total_minor, updated_at = now()
  from orders o
 where o.id = p.order_id and o.organization_id = p.organization_id
   and p.status in ('pending', 'pending_collection')
   and p.amount_minor is distinct from o.total_minor
   and not exists (select 1 from payments other
                    where other.organization_id = p.organization_id
                      and other.order_id = p.order_id and other.id <> p.id)
   and not exists (select 1 from settlement_lines sl
                    where sl.organization_id = p.organization_id and sl.order_id = p.order_id);
