-- One-time repair of the amounts saved before 20261228000200: an uncollected
-- payment takes its order's total. Only the amount changes, only where it is
-- wrong, and every old amount is kept in audit_log, so each can be put back.
-- Left alone: collected payments, orders with statement lines or several
-- payments, another currency, and orders refunded in Shopify (their total is
-- what is left after the refund, not what the courier was to collect), and
-- orders marked shipped that no shipment confirms.
with due as (
  select p.id, p.organization_id, p.amount_minor, p.updated_at, p.status, o.total_minor
    from payments p
    join orders o on o.id = p.order_id and o.organization_id = p.organization_id
   where p.status in ('pending', 'pending_collection')
     and p.amount_minor is distinct from o.total_minor
     and p.currency = o.currency
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id)
     and not exists (select 1 from settlement_lines sl
                      where sl.organization_id = p.organization_id and sl.order_id = p.order_id)
     and not exists (select 1 from shopify_order_imports i
                      where i.organization_id = p.organization_id and i.order_id = p.order_id
                        and i.refunded_minor > 0)
     -- Shipped with no shipment to prove it: a person reviews these first.
     and not (o.status = 'shipped' and not exists (
                select 1 from shipments s
                 where s.organization_id = p.organization_id and s.order_id = p.order_id))
     for update of p
), repaired as (
  update payments p set amount_minor = due.total_minor, updated_at = now()
    from due where p.id = due.id
  returning p.id
)
insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
select due.organization_id, 'system', null, 'payment.amount_repaired', 'payment', due.id::text,
       jsonb_build_object('amountMinor', due.amount_minor, 'status', due.status, 'updatedAt', due.updated_at),
       jsonb_build_object('amountMinor', due.total_minor, 'reason', '20261228000300_repair_payment_amounts')
  from due join repaired using (id);
