-- COD payments keep how much cash the courier's statements report, and their
-- status follows from it. settlement_lines stays the record; this is derived.
-- 'collected' = reported in full, in the payment's currency. It does not mean
-- the courier has paid the business.

-- Give up rather than queue every reader of payments behind a long query. The
-- runner wraps this file in one transaction: nothing is changed, run it again.
set local lock_timeout = '5s';

-- Same order as an import, so a running one cannot deadlock with this.
lock table settlement_files, settlement_lines in share row exclusive mode;

-- 1. One file per business and content. Which copy of an existing duplicate
--    counts is a person's decision, so stop and change nothing.
do $$
declare n integer;
begin
  select count(*) into n from (
    select 1 from settlement_files
     group by organization_id, file_hash having count(*) > 1) d;
  if n > 0 then
    raise exception 'settlement_files has % file(s) imported more than once; review them before this migration', n;
  end if;
end $$;

create unique index if not exists settlement_files_tenant_hash_key
  on settlement_files (organization_id, file_hash);

-- 2. The amount collected.
alter table payments add column if not exists collected_minor integer not null default 0;
comment on column payments.collected_minor is
  'Net cash courier statements report for this order, in the payment currency. Recomputed from settlement_lines, never incremented. Not proof of remittance.';

-- 3. Payments marked collected without enough reported cash are corrected in
--    step 7. Their old state is kept here first.
insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
select p.organization_id, 'system', null, 'payment.collection_corrected', 'payment', p.id::text,
       jsonb_build_object('status', p.status, 'collectedAt', p.collected_at, 'amountMinor', p.amount_minor),
       jsonb_build_object('collectedMinor', s.collected, 'reason', '20261229000100_cod_partial_collection')
  from payments p
 cross join lateral (
       select coalesce(sum(sl.amount_minor), 0) as collected
         from settlement_lines sl
        where sl.organization_id = p.organization_id and sl.order_id = p.order_id
          and sl.currency = p.currency) s
 where p.method = 'cod' and p.status = 'collected'
   and (p.amount_minor <= 0 or s.collected < p.amount_minor);

-- 4. The status follows from the two amounts, whoever writes them.
create or replace function trg_payment_collection_status() returns trigger
language plpgsql set search_path = public as $$
declare was_collected_at timestamptz;
begin
  if new.method <> 'cod'
     or new.status not in ('pending', 'pending_collection', 'partially_collected', 'collected') then
    return new;  -- prepaid, failed and returned are not derived
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'collected' then was_collected_at := old.collected_at; end if;
  end if;

  if new.amount_minor > 0 and new.collected_minor >= new.amount_minor then
    new.status := 'collected';
    new.collected_at := coalesce(was_collected_at, now());
  elsif new.amount_minor > 0 and new.collected_minor > 0 then
    new.status := 'partially_collected';
    new.collected_at := null;
  else
    if new.status not in ('pending', 'pending_collection') then new.status := 'pending'; end if;
    new.collected_at := null;
  end if;
  return new;
end $$;

revoke all on function trg_payment_collection_status() from public, anon, authenticated;

drop trigger if exists trg_payment_collection_status on payments;
create trigger trg_payment_collection_status
  before insert or update of amount_minor, collected_minor, status, method on payments
  for each row execute function trg_payment_collection_status();

-- 5. The amount due keeps following the order's total, both ways, while a
--    payment is partial: the cash fact is in collected_minor. A collected COD
--    payment follows it only upwards: more is owed than was collected. A lower
--    total is usually a refund, which must not look like over-collection.
--    Replaces the function of 20261228000200.
create or replace function trg_payment_follows_total() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments p
     set amount_minor = new.total_minor, updated_at = now()
   where p.organization_id = new.organization_id and p.order_id = new.id
     and p.amount_minor is distinct from new.total_minor
     and (p.status in ('pending', 'pending_collection', 'partially_collected')
          or (p.method = 'cod' and p.status = 'collected' and new.total_minor > p.amount_minor))
     -- Once the parcel is made, a refund lowers Shopify's total, not the cash
     -- the courier must hand over. Before that, the lower total is what it will ask for.
     and not (p.method = 'cod' and new.total_minor < p.amount_minor
              and (new.status in ('label_created', 'shipped', 'out_for_delivery', 'delivered', 'returned_to_sender', 'closed')
                   or exists (select 1 from shipments s
                               where s.organization_id = new.organization_id and s.order_id = new.id
                                 and s.status <> 'cancelled' and s.tracking_number is not null))
              and exists (select 1 from shopify_order_imports i
                           where i.organization_id = new.organization_id and i.order_id = new.id
                             and i.refunded_minor > 0))
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id);
  return null;
end $$;

revoke all on function trg_payment_follows_total() from public, anon, authenticated;

-- 6. 20261228000300 did not repair the due of orders with statement lines.
--    Which figure is right is a person's decision: say how many, change none.
do $$
declare n integer;
begin
  select count(*) into n
    from payments p
    join orders o on o.organization_id = p.organization_id and o.id = p.order_id
   where p.method = 'cod' and p.amount_minor is distinct from o.total_minor
     and exists (select 1 from settlement_lines sl
                  where sl.organization_id = p.organization_id and sl.order_id = p.order_id);
  if n > 0 then
    raise warning '% COD payment(s) with statement lines have an amount due that differs from the order total; review them', n;
  end if;
end $$;

-- 7. Existing rows: only those with statement lines or already 'collected'.
update payments p
   set collected_minor = coalesce((
         select sum(sl.amount_minor) from settlement_lines sl
          where sl.organization_id = p.organization_id and sl.order_id = p.order_id
            and sl.currency = p.currency), 0)::integer,
       updated_at = now()
 where p.method = 'cod'
   and (p.status = 'collected'
        or exists (select 1 from settlement_lines sl
                    where sl.organization_id = p.organization_id and sl.order_id = p.order_id));
