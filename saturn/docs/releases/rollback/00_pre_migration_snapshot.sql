-- Run ONCE, just before the 10 migrations, after the backup. This WRITES (four
-- small copies in the private operix_meta schema), so it needs the owner's
-- approval like the migrations. No names, phones or addresses are copied.
-- The rollbacks of 20261228000300, 20261229000100, 20261229000200 and
-- 20261230000100 read it.
-- It stops if it was already run: a second copy would hide the old values.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
create table operix_meta.pre_release_payments as
  select p.id, p.organization_id, p.order_id, p.method, p.currency, p.status,
         p.amount_minor, p.collected_at, p.updated_at,
         o.status as order_status, o.total_minor as order_total_minor, now() as taken_at
    from payments p join orders o on o.id = p.order_id;
alter table operix_meta.pre_release_payments add primary key (id);
create table operix_meta.pre_release_bosta as
  select organization_id, history_page, history_done, now() as taken_at from bosta_connections;
create table operix_meta.pre_release_settlement as
  select id, organization_id, order_id, amount_minor, currency, deduction_minor, created_at from settlement_lines;
alter table operix_meta.pre_release_settlement add primary key (id);
create table operix_meta.pre_release_shipment_requests as
  select id, organization_id, idempotency_key, status, created_at from shipment_requests;
alter table operix_meta.pre_release_shipment_requests add primary key (id);
revoke all on operix_meta.pre_release_shipment_requests, operix_meta.pre_release_payments, operix_meta.pre_release_bosta, operix_meta.pre_release_settlement from public;
commit;
-- Check: both numbers must be equal.
select (select count(*) from payments) as payments, (select count(*) from operix_meta.pre_release_payments) as copied;
