-- Deposits: an order part-paid in the shop is collected for the rest only.
--
-- One payments row per order, as before. On a cash-on-delivery row,
-- amount_minor is what the courier must collect: the order's total less
-- prepaid_minor. Nothing sets prepaid_minor until a business switches deposits
-- on (tenant_settings, key payments.shopify_deposits), so this file changes no
-- amount: with prepaid_minor = 0 every rule below is the rule of today.
--
-- Going back: run step 5 of 20261229000100 and cancellation_facts of
-- 20270103001700 again. Leave the columns while any prepaid_minor is above 0:
-- without them the courier would be asked for the deposit a second time.
set local lock_timeout = '5s';

-- 1. The part paid before delivery.
alter table payments add column if not exists prepaid_minor integer not null default 0;
alter table payments drop constraint if exists payments_prepaid_check;
alter table payments add constraint payments_prepaid_check
  check (prepaid_minor >= 0 and (method = 'cod' or prepaid_minor = 0));
comment on column payments.prepaid_minor is
  'COD only: paid by the customer before delivery. amount_minor is the order total less this. Set from Shopify, never added up.';
comment on column payments.amount_minor is
  'COD: the cash the courier must collect (order total less prepaid_minor). Prepaid: the order total.';

-- 2. Shopify's money figures as last read. NULL means not known, never 0.
alter table shopify_order_imports
  add column if not exists received_minor bigint,
  add column if not exists outstanding_minor bigint,
  add column if not exists capturable_minor bigint,
  add column if not exists money_refunded_minor bigint,
  add column if not exists money_currency text,
  add column if not exists money_read_at timestamptz;
comment on column shopify_order_imports.received_minor is
  'What Shopify says the customer paid so far, before refunds. NULL: not known.';
comment on column shopify_order_imports.money_refunded_minor is
  'Refunds in the same reading as received_minor. NULL: not known (refunded_minor is 0 then).';

-- 3. The cash to collect follows the order's total less the deposit. Every
--    condition is the one of 20261229000100, with `due` for the total.
create or replace function trg_payment_follows_total() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments p
     set amount_minor = greatest(new.total_minor - p.prepaid_minor, least(new.total_minor, 0)), updated_at = now()
   where p.organization_id = new.organization_id and p.order_id = new.id
     and p.amount_minor is distinct from greatest(new.total_minor - p.prepaid_minor, least(new.total_minor, 0))
     and (p.status in ('pending', 'pending_collection', 'partially_collected')
          or (p.method = 'cod' and p.status = 'collected' and greatest(new.total_minor - p.prepaid_minor, least(new.total_minor, 0)) > p.amount_minor))
     -- Once the parcel is made, a refund lowers Shopify's total, not the cash
     -- the courier must hand over. Before that, the lower total is what it will ask for.
     and not (p.method = 'cod' and greatest(new.total_minor - p.prepaid_minor, least(new.total_minor, 0)) < p.amount_minor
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

-- 4. A deposit is the customer's money: cancelling asks what becomes of it.
--    Otherwise the function of 20270103001700, unchanged.
create or replace function cancellation_facts(p_org uuid, p_order uuid)
returns table (wish text, disposition text, parcel boolean, parcel_unknown boolean, collected boolean, prepaid boolean, shopify_status text)
language plpgsql security definer set search_path = public as $$
declare v_wish text; v_disposition text;
begin
  if app_session_user() is not null and not app_has_perm(p_org, 'orders:read') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select c.status, c.payment_disposition into v_wish, v_disposition from order_cancellations c
   where c.organization_id = p_org and c.order_id = p_order and c.status in ('waiting_approval', 'blocked', 'authorized') for update;
  return query
  select v_wish, v_disposition,
         exists (select 1 from shipments s where s.organization_id = p_org and s.order_id = p_order and s.status <> 'cancelled'),
         -- Asked Bosta for a parcel without a clear answer, got one that is not
         -- saved here yet, or found one that may be this order's.
         exists (select 1 from shipment_requests q where q.organization_id = p_org and q.order_id = p_order
                    and (q.status in ('pending', 'unknown')
                      or (q.status = 'succeeded' and not exists (
                            select 1 from shipments s where s.organization_id = p_org and s.order_id = p_order
                               and s.tracking_number = coalesce(substring(q.response_body from '"trackingNumber"\s*:\s*"([^"]+)"'), s.tracking_number)))))
         or exists (select 1 from exceptions x where x.organization_id = p_org and x.order_id = p_order
                       and x.status = 'open' and x.reason_code = 'SHIPMENT_MATCH_CONFLICT'),
         exists (select 1 from payments p where p.organization_id = p_org and p.order_id = p_order and coalesce(p.collected_minor, 0) > 0),
         -- What was saved from Shopify may be old: it can say "paid", never "not paid". Only a live answer can.
         coalesce((select i.financial_status in ('paid', 'partially_paid', 'authorized', 'partially_refunded')
                     from shopify_order_imports i where i.organization_id = p_org and i.order_id = p_order limit 1), false)
         or exists (select 1 from payments p where p.organization_id = p_org and p.order_id = p_order
                       and (p.method <> 'cod' or p.prepaid_minor > 0)),
         (select i.shopify_status from shopify_order_imports i where i.organization_id = p_org and i.order_id = p_order limit 1);
end $$;
revoke all on function cancellation_facts(uuid, uuid) from public, anon, authenticated;
grant execute on function cancellation_facts(uuid, uuid) to ops_app;

-- 5. One open question of each kind per order.
create unique index if not exists exceptions_one_open_money_question
  on exceptions (organization_id, order_id, reason_code)
  where status = 'open' and reason_code in ('PAID_AFTER_PARCEL', 'PAID_MORE_THAN_TOTAL', 'PARCEL_CASH_DIFFERS');
