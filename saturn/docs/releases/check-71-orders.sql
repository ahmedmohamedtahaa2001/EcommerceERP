-- READ ONLY, after the deploy. The orders that were marked shipped without a
-- shipment, against the snapshot. Order ids only. Every line that shows is an
-- order whose amount or status moved since: explained by a person linking it,
-- or by a change in Shopify, or it is a reason to stop. None is expected at once.
begin transaction read only;
select p.order_id, s.order_status as status_before, o.status as status_now,
       s.amount_minor as amount_before, p.amount_minor as amount_now
  from operix_meta.pre_release_payments s
  join payments p on p.id = s.id join orders o on o.id = p.order_id
 where s.order_status = 'shipped'
   and not exists (select 1 from shipments x where x.order_id = p.order_id and x.created_at < s.taken_at)
   and (p.amount_minor <> s.amount_minor or o.status <> s.order_status);
rollback;
