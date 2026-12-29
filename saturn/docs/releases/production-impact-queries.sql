-- PRODUCTION IMPACT QUERIES for the 10 migrations 20261222000300 … 20261230000200.
-- READ ONLY. Every block opens a read-only transaction, so the database itself
-- refuses a write, and stops after 20 seconds. No names, phones, addresses,
-- tracking numbers or tokens are returned: only counts, sums and ids.
-- Money is in minor units (piastres): divide by 100 for EGP.
--
-- Run one block at a time (a SQL editor shows only the last result), as the
-- database owner role: row security hides rows from other roles.
-- Blocks 1 to 7 and 10: BEFORE migrating. Blocks 8 and 9: AFTER.

-- ───────── 1. Preconditions. Every "ok" must be true. ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select check_name, found, ok from (
  select 1 as n, 'applied migrations (expect 45)' as check_name, count(*)::text as found, count(*) = 45 as ok
    from operix_meta.applied_migrations
  union all
  select 2, 'newest applied migration', max(name), max(name) = '20261222000200_sync_runs_interrupted.sql'
    from operix_meta.applied_migrations
  union all
  select 3, 'role sees all payments (owner or bypass)', current_user::text,
         pg_has_role(current_user, (select relowner from pg_class where oid = 'public.payments'::regclass), 'usage')
  union all
  select 4, 'statement files imported more than once (stops 20261229000100)', count(*)::text, count(*) = 0
    from (select 1 from settlement_files group by organization_id, file_hash having count(*) > 1) d
  union all
  select 5, 'orders whose cash is too large for the column (stops 20261229000100)', count(*)::text, count(*) = 0
    from (select 1 from settlement_lines where order_id is not null group by organization_id, order_id, currency
          having abs(sum(amount_minor::bigint)) > 2147483647) d
  union all
  select 6, 'open shipment reviews repeated for one order (stops 20261229000200)', count(*)::text, count(*) = 0
    from (select 1 from exceptions
           where status = 'open' and reason_code in ('SHIPMENT_NOT_LINKED', 'SHIPMENT_MATCH_CONFLICT',
                 'SHIPMENT_BEFORE_CONFIRMATION', 'DELIVERY_RESULT_CONFLICT', 'FINAL_RESULT_UNKNOWN')
           group by organization_id, order_id, reason_code having count(*) > 1) d
  union all
  select 7, 'new objects that already exist (hand-made changes)', count(*)::text, count(*) = 0
    from (select 1 from information_schema.columns
           where table_schema = 'public' and (table_name, column_name) in (('payments', 'collected_minor'),
                 ('shopify_connections', 'shop_currency'), ('shipments', 'link_method'),
                 ('bosta_connections', 'history_status'), ('returns', 'kind'), ('exceptions', 'outcome'),
                 ('shipment_requests', 'unique_reference'))
          union all
          select 1 from pg_class where relname in ('return_inspections', 'settlement_files_tenant_hash_key', 'courier_statement_approvals')) d
  union all
  select 8, 'payment statuses the release does not know', coalesce(string_agg(distinct status, ', '), 'none'), count(*) = 0
    from payments where status not in ('pending', 'pending_collection', 'collected', 'failed', 'returned')
  union all
  select 9, 'transactions open for more than 5 seconds (they block the locks)', count(*)::text, count(*) = 0
    from pg_stat_activity
   where datname = current_database() and pid <> pg_backend_pid() and xact_start < now() - interval '5 seconds'
  union all
  select 10, 'open parcel reviews repeated for one order (stops 20261230000100)', count(*)::text, count(*) = 0
    from (select 1 from exceptions
           where status = 'open' and reason_code in ('SHIPMENT_CREATE_UNCLEAR', 'SHIPMENT_DUPLICATE', 'SHIPMENT_OF_CANCELLED_ORDER')
           group by organization_id, order_id, reason_code having count(*) > 1) d
) t order by n;
rollback;

-- ───────── 2. Rows each migration changes (as written in the release). ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select * from (
  select '20261222000300' as migration, 'rows changed (columns only)' as what, 0::bigint as row_count
  union all select '20261228000100', 'rows changed (function only)', 0
  union all select '20261228000200', 'rows changed now (trigger only)', 0
  union all
  select '20261228000300', 'payments whose amount changes', count(*)
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
   where p.currency = o.currency
     and not exists (select 1 from shopify_order_imports r where r.organization_id = p.organization_id and r.order_id = p.order_id and r.refunded_minor > 0)
     and not (o.status = 'shipped' and not exists (select 1 from shipments sh where sh.organization_id = p.organization_id and sh.order_id = p.order_id))
     and p.status in ('pending', 'pending_collection') and p.amount_minor is distinct from o.total_minor
     and not exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id)
     and not exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id)
  union all
  select '20261228000300', 'left alone: amount differs, but refunded, other currency, or shipped without a shipment', count(*)
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
   where p.status in ('pending', 'pending_collection') and p.amount_minor is distinct from o.total_minor
     and (p.currency <> o.currency
          or exists (select 1 from shopify_order_imports r where r.organization_id = p.organization_id and r.order_id = p.order_id and r.refunded_minor > 0)
          or (o.status = 'shipped' and not exists (select 1 from shipments sh where sh.organization_id = p.organization_id and sh.order_id = p.order_id)))
  union all select '20261228000400', 'rows changed (function only)', 0
  union all
  select '20261229000100', 'COD payments recomputed (collected, or on a statement)', count(*)
    from payments p
   where p.method = 'cod' and (p.status = 'collected' or exists (select 1 from settlement_lines s
         where s.organization_id = p.organization_id and s.order_id = p.order_id))
  union all
  select '20261229000100', 'of those: "collected" reopened, audit entry written', count(*)
    from payments p
   where p.method = 'cod' and p.status = 'collected'
     and (p.amount_minor <= 0 or p.amount_minor > (select coalesce(sum(s.amount_minor), 0) from settlement_lines s
          where s.organization_id = p.organization_id and s.order_id = p.order_id and s.currency = p.currency))
  union all
  select '20261229000200', 'Bosta links set to read history again', count(*)
    from bosta_connections where history_done or history_page > 1
  union all
  select '20261229000300', 'returns given the default kind (no rewrite)', count(*) from returns
  union all
  select '20261230000100', 'parcel requests given their order', count(*)
    from shipment_requests q join orders o on o.organization_id = q.organization_id and q.idempotency_key = 'bosta-create:' || o.id::text
  union all
  select '20261230000100', 'older unclear requests marked superseded', count(*)
    from shipment_requests q where q.status in ('pending', 'unknown') and exists (
      select 1 from shipment_requests n where n.organization_id = q.organization_id and n.idempotency_key = q.idempotency_key
         and n.status in ('pending', 'unknown') and (n.created_at, n.id) > (q.created_at, q.id))
  union all
  select '20261230000200', 'rows changed (new table and trigger)', 0
) t order by 1, 2;
rollback;

-- ───────── 3. Payments and statement lines as they are now. ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select p.organization_id, p.currency, p.method, p.status as payment_status, o.status as order_status,
       count(*) as payments, sum(p.amount_minor::bigint) as amount_minor, sum(o.total_minor::bigint) as order_total_minor,
       count(*) filter (where p.amount_minor is distinct from o.total_minor) as amount_differs_from_total
  from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
 group by 1, 2, 3, 4, 5 order by 1, 2, 3, 4, 5;
rollback;

-- ───────── 4. BEFORE and projected AFTER, computed without writing. ─────────
-- Keep the output. Block 9 gives the real AFTER in the same shape.
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
with lines as (
  select organization_id, order_id, currency, sum(amount_minor::bigint) as cash
    from settlement_lines where order_id is not null group by 1, 2, 3
), base as (
  select p.id, p.organization_id, p.order_id, p.method, p.currency, p.status, o.status as order_status,
         p.amount_minor::bigint as amount, o.total_minor::bigint as total,
         coalesce(l.cash, 0) as cash,
         exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id) as on_statement,
         exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id) as several,
         (p.currency = o.currency
          and not exists (select 1 from shopify_order_imports r where r.organization_id = p.organization_id and r.order_id = p.order_id and r.refunded_minor > 0)
          and not (o.status = 'shipped' and not exists (select 1 from shipments sh where sh.organization_id = p.organization_id and sh.order_id = p.order_id))) as allowed
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
    left join lines l on l.organization_id = p.organization_id and l.order_id = p.order_id and l.currency = p.currency
), step1 as (  -- 20261228000300
  select *, case when status in ('pending', 'pending_collection') and not several and not on_statement and allowed
                 then total else amount end as amount_after from base
), step2 as (  -- 20261229000100
  select *, case when method = 'cod' and (status = 'collected' or on_statement) then cash else 0 end as collected_after,
         method = 'cod' and (status = 'collected' or on_statement) and status in ('pending', 'pending_collection', 'collected') as derived
    from step1
), step3 as (
  select *, case when not derived then status
                 when amount_after > 0 and collected_after >= amount_after then 'collected'
                 when amount_after > 0 and collected_after > 0 then 'partially_collected'
                 when status = 'collected' then 'pending' else status end as status_after
    from step2
), both_sides as (
  select 'before' as phase, organization_id, currency, method, status as payment_status, order_status, amount,
         case when method = 'cod' then cash else 0 end as collected from step3
  union all
  select 'projected after', organization_id, currency, method, status_after, order_status, amount_after, collected_after from step3
)
select phase, organization_id, currency, method, payment_status, order_status,
       case when method <> 'cod' then 'not COD' when amount <= 0 then 'nothing due'
            when collected <= 0 then 'no cash' when collected < amount then 'part'
            when collected = amount then 'full' else 'over' end as cash_state,
       count(*) as payments, sum(amount) as amount_minor, sum(collected) as collected_minor,
       sum(case when method = 'cod' and payment_status not in ('failed', 'returned')
                then greatest(amount - greatest(collected, 0), 0) else 0 end) as outstanding_minor,
       sum(case when method = 'cod' then greatest(collected - greatest(amount, 0), 0) else 0 end) as over_collected_minor
  from both_sides group by 1, 2, 3, 4, 5, 6, 7 order by 1, 2, 3, 4, 5, 6, 7;
rollback;

-- ───────── 5. Payments whose amount differs, by kind of record. ─────────
-- "left alone" kinds are not changed; their before and after show what would differ.
-- Each payment is counted once, under the first kind that fits.
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
with due as (
  select p.organization_id, p.order_id, p.method, p.currency, o.currency as order_currency, o.status as order_status,
         p.amount_minor::bigint as amount, o.total_minor::bigint as total,
         coalesce(i.refunded_minor, 0) as refunded, i.financial_status,
         exists (select 1 from shipments sh where sh.organization_id = p.organization_id and sh.order_id = p.order_id) as has_shipment,
         (select sum(l.quantity::bigint * l.unit_price_minor) from order_lines l
           where l.organization_id = p.organization_id and l.order_id = p.order_id) as items_now,
         (select sum(round((x ->> 'price')::numeric * 100) * (x ->> 'quantity')::numeric)
            from jsonb_array_elements(case when jsonb_typeof(i.payload -> 'line_items') = 'array' then i.payload -> 'line_items' else '[]' end) x
           where x ->> 'price' ~ '^\d+(\.\d+)?$' and x ->> 'quantity' ~ '^\d+$') as items_at_import
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
    left join lateral (select refunded_minor, financial_status, payload from shopify_order_imports i
                        where i.organization_id = p.organization_id and i.order_id = p.order_id limit 1) i on true
   where p.status in ('pending', 'pending_collection') and p.amount_minor is distinct from o.total_minor
     and not exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id)
     and not exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id)
)
select organization_id,
       case when currency <> order_currency then '1 left alone: other currency than the order'
            when refunded > 0 then '2 left alone: refunded in Shopify'
            when order_status = 'shipped' and not has_shipment then '2 left alone: shipped, no shipment'
            when total <= 0 then '3 new amount is zero'
            when financial_status in ('partially_paid', 'paid', 'partially_refunded', 'refunded', 'voided') then '4 Shopify: ' || financial_status
            when amount is distinct from items_now and amount is distinct from coalesce(items_at_import, items_now) then '5 old amount not explained (agreed by hand?)'
            when method <> 'cod' then '6 prepaid'
            when order_status in ('delivered', 'returned_to_sender', 'closed') then '7 finished order'
            when order_status = 'cancelled' then '8 cancelled order'
            else '9 known bug: items without discount and shipping' end as kind,
       case when total > amount then 'up' else 'down' end as direction,
       count(*) as payments, sum(amount) as before_minor, sum(total) as after_minor, sum(total - amount) as change_minor
  from due
 group by 1, 2, 3 order by 1, 2, 3;
rollback;

-- ───────── 6. The records a person should read first: order ids only. ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
with due as (
  select p.organization_id, p.order_id, p.amount_minor as before_minor, o.total_minor as after_minor, o.status as order_status,
         array_remove(array[
           case when p.currency <> o.currency then 'other currency' end,
           case when i.refunded_minor > 0 then 'refunded' end,
           case when o.total_minor <= 0 then 'new amount zero' end,
           case when i.financial_status in ('partially_paid', 'paid') then i.financial_status end,
           case when p.amount_minor is distinct from (select sum(l.quantity::bigint * l.unit_price_minor) from order_lines l
                       where l.organization_id = p.organization_id and l.order_id = p.order_id)
                 and (i.payload is null or p.amount_minor is distinct from (
                       select sum(round((x ->> 'price')::numeric * 100) * (x ->> 'quantity')::numeric)
                         from jsonb_array_elements(case when jsonb_typeof(i.payload -> 'line_items') = 'array' then i.payload -> 'line_items' else '[]' end) x
                        where x ->> 'price' ~ '^\d+(\.\d+)?$' and x ->> 'quantity' ~ '^\d+$'))
                then 'old amount not explained' end], null) as reasons
    from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
    left join lateral (select refunded_minor, financial_status, payload from shopify_order_imports i
                        where i.organization_id = p.organization_id and i.order_id = p.order_id limit 1) i on true
   where p.status in ('pending', 'pending_collection') and p.amount_minor is distinct from o.total_minor
     and not exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id)
     and not exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id)
)
select * from due where cardinality(reasons) > 0 order by organization_id, order_id;
rollback;

-- ───────── 7. Records the migrations leave alone but a person must settle. ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select p.organization_id,
       count(*) filter (where s.on_statement and p.method = 'cod' and p.amount_minor <> o.total_minor) as on_statement_and_amount_differs,
       count(*) filter (where s.several and p.status in ('pending', 'pending_collection') and p.amount_minor <> o.total_minor) as several_payments_and_amount_differs,
       count(*) filter (where p.status in ('collected', 'failed', 'returned') and p.amount_minor <> o.total_minor) as finished_payment_and_amount_differs,
       count(*) filter (where p.method = 'cod' and p.status in ('failed', 'returned') and s.on_statement) as failed_or_returned_with_cash,
       count(*) filter (where p.method = 'cod' and p.status = 'collected' and p.collected_at is null) as collected_without_a_date,
       count(*) filter (where p.method = 'cod' and p.status in ('pending', 'pending_collection')
                          and o.status in ('delivered', 'closed')) as delivered_and_not_yet_collected,
       count(*) filter (where p.method = 'cod' and s.other_currency) as cash_in_another_currency
  from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
 cross join lateral (select
   exists (select 1 from settlement_lines l where l.organization_id = p.organization_id and l.order_id = p.order_id) as on_statement,
   exists (select 1 from settlement_lines l where l.organization_id = p.organization_id and l.order_id = p.order_id and l.currency <> p.currency) as other_currency,
   exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id) as several) s
 group by 1 order by 1;
rollback;

-- ───────── 10. (BEFORE) Orders whose parcel request is unclear: ids only. ─────────
-- After 20261230000100 no parcel can be made for these until a person decides.
-- "later_answer" true: a newer request did get an answer, so it is probably settled.
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select q.organization_id, o.id as order_id, o.status as order_status, count(*) as unclear_requests, max(q.created_at) as newest,
       exists (select 1 from shipment_requests n where n.organization_id = q.organization_id and n.idempotency_key = q.idempotency_key
                 and n.status in ('succeeded', 'failed') and n.created_at > max(q.created_at)) as later_answer,
       exists (select 1 from shipments s where s.organization_id = q.organization_id and s.order_id = o.id) as has_shipment
  from shipment_requests q join orders o on o.organization_id = q.organization_id and q.idempotency_key = 'bosta-create:' || o.id::text
 where q.status in ('pending', 'unknown')
 group by q.organization_id, q.idempotency_key, o.id, o.status order by newest desc;
rollback;

-- ───────── 8. AFTER migrating: the first six numbers must be 0. ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select
  (select 10 - count(*) from operix_meta.applied_migrations
    where name >= '20261222000300' and name < '20261230000300') as migrations_missing,
  (select count(*) from payments p where p.method = 'cod' and p.collected_minor <> (
     select coalesce(sum(l.amount_minor), 0) from settlement_lines l
      where l.organization_id = p.organization_id and l.order_id = p.order_id and l.currency = p.currency)) as collected_differs_from_statements,
  (select count(*) from payments p where p.method = 'cod' and p.status in ('pending', 'pending_collection', 'partially_collected', 'collected')
     and (case when p.amount_minor > 0 and p.collected_minor >= p.amount_minor then 'collected'
               when p.amount_minor > 0 and p.collected_minor > 0 then 'partially_collected' else 'open' end)
      <> (case when p.status in ('pending', 'pending_collection') then 'open' else p.status end)) as status_does_not_match_cash,
  (select count(*) from payments where method <> 'cod' and collected_minor <> 0) as cash_on_prepaid,
  (select count(*) from (select 1 from shipment_requests where status in ('pending', 'unknown')
     group by organization_id, idempotency_key having count(*) > 1) d) as orders_with_two_open_parcel_requests,
  (select count(*) from courier_statement_approvals where revoked_at is null) as couriers_already_approved,
  -- This one may be above 0: old code saved orders between the migration and
  -- the deployment; the repair left refunded orders and shipped orders
  -- without a shipment for a person; or a payment
  -- was "collected" before, so the repair skipped it, and is open again now.
  (select count(*) from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
    where p.status in ('pending', 'pending_collection') and p.amount_minor is distinct from o.total_minor
      and not exists (select 1 from payments x where x.organization_id = p.organization_id and x.order_id = p.order_id and x.id <> p.id)
      and not exists (select 1 from settlement_lines s where s.organization_id = p.organization_id and s.order_id = p.order_id)) as open_amounts_still_different;
rollback;

-- ───────── 9. The real AFTER, same shape as block 4. Must equal its "projected after". ─────────
begin transaction read only;
set local statement_timeout = '20s'; set local lock_timeout = '2s';
select 'real after' as phase, p.organization_id, p.currency, p.method, p.status as payment_status, o.status as order_status,
       case when p.method <> 'cod' then 'not COD' when p.amount_minor <= 0 then 'nothing due'
            when p.collected_minor <= 0 then 'no cash' when p.collected_minor < p.amount_minor then 'part'
            when p.collected_minor = p.amount_minor then 'full' else 'over' end as cash_state,
       count(*) as payments, sum(p.amount_minor::bigint) as amount_minor, sum(p.collected_minor::bigint) as collected_minor,
       sum(case when p.method = 'cod' and p.status not in ('failed', 'returned')
                then greatest(p.amount_minor::bigint - greatest(p.collected_minor, 0), 0) else 0 end) as outstanding_minor,
       sum(case when p.method = 'cod' then greatest(p.collected_minor::bigint - greatest(p.amount_minor, 0), 0) else 0 end) as over_collected_minor
  from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
 group by 1, 2, 3, 4, 5, 6, 7 order by 1, 2, 3, 4, 5, 6, 7;
rollback;
