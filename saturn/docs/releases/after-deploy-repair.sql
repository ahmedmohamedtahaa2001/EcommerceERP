-- Orders that arrived AFTER 20261228000300 ran and BEFORE the new code was live.
-- Live code saved the items' sum as the amount to collect; nothing else fixes it.
-- Run in psql, after the new code is live. Same conditions as that migration,
-- for payments made since then (and 10 minutes before, for orders being saved at
-- that moment). Refunded orders, orders shipped without a shipment, and orders
-- with several payments or a statement line stay as they are, for a person. Part 1 only reads. Part 2 WRITES and needs the
-- owner's approval; it keeps every old amount in audit_log.
\set ON_ERROR_STOP on

-- Part 1. Expect a few rows, or none. Order ids and amounts only (piastres).
begin transaction read only;
select p.organization_id, p.order_id, p.amount_minor as saved, o.total_minor as order_total
  from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
 where p.created_at >= (select applied_at - interval '10 minutes' from operix_meta.applied_migrations where name = '20261228000300_repair_payment_amounts.sql')
   and p.status in ('pending', 'pending_collection') and p.currency = o.currency
   and p.amount_minor is distinct from o.total_minor
 order by p.created_at;
rollback;

\if :{?write}
-- Part 2. psql -v write=1
begin;
set local lock_timeout = '5s';
with due as (
  select p.id, p.organization_id, p.amount_minor, p.updated_at, p.status, o.total_minor
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
   where p.created_at >= (select applied_at - interval '10 minutes' from operix_meta.applied_migrations where name = '20261228000300_repair_payment_amounts.sql')
     and p.status in ('pending', 'pending_collection') and p.currency = o.currency
     and p.amount_minor is distinct from o.total_minor
     and not exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id)
     and not exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id)
     and not exists (select 1 from shopify_order_imports i where i.organization_id = p.organization_id and i.order_id = p.order_id and i.refunded_minor > 0)
     and not (o.status = 'shipped' and not exists (select 1 from shipments s where s.organization_id = p.organization_id and s.order_id = p.order_id))
     for update of p
), repaired as (
  update payments p set amount_minor = due.total_minor, updated_at = now() from due where p.id = due.id returning p.id
)
insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
select due.organization_id, 'system', null, 'payment.amount_repaired', 'payment', due.id::text,
       jsonb_build_object('amountMinor', due.amount_minor, 'status', due.status, 'updatedAt', due.updated_at),
       jsonb_build_object('amountMinor', due.total_minor, 'reason', 'after-deploy-repair')
  from due join repaired using (id);
commit;
\endif
