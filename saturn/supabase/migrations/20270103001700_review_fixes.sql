-- Fixes from the independent review of the unreleased build.
-- Adds columns, functions and stricter rules; changes no business figure.
-- Going back: drop the two columns, the triggers and functions below, and run
-- the policy and trigger parts of 20270103001500 again.

set local lock_timeout = '5s';

-- ---- Messages ---------------------------------------------------------------
-- Every confirmation message of a task, so an answer to an older one still
-- finds its own order and never another.
alter table cod_tasks add column if not exists message_ids text[] not null default '{}';
update cod_tasks set message_ids = array[last_message_id] where last_message_id is not null and message_ids = '{}';
create index if not exists cod_tasks_message_ids_idx on cod_tasks using gin (message_ids);

-- Rows from before the queue got the migration's time as "last changed", which
-- would raise an alert about old failures. New rows always have a next try.
update recipe_runs set updated_at = created_at
 where next_attempt_at is null and claimed_at is null and updated_at > created_at;

-- ---- Cancellations ----------------------------------------------------------
-- What stands against cancelling, read whole: a role that may not see parcels
-- or payments must not get "there is none". Locks the open wish, so it can't be
-- withdrawn between this look and the cancelling.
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
         or exists (select 1 from payments p where p.organization_id = p_org and p.order_id = p_order and p.method <> 'cod'),
         (select i.shopify_status from shopify_order_imports i where i.organization_id = p_org and i.order_id = p_order limit 1);
end $$;
revoke all on function cancellation_facts(uuid, uuid) from public, anon, authenticated;
grant execute on function cancellation_facts(uuid, uuid) to ops_app;

create or replace function trg_cancellation_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status not in ('waiting_approval', 'authorized') then
      raise exception 'a cancellation starts waiting or authorized' using errcode = '42501';
    end if;
  elsif new.organization_id <> old.organization_id or new.order_id <> old.order_id or new.kind <> old.kind
     or new.source <> old.source or new.reason <> old.reason or new.actor_id is distinct from old.actor_id
     or (new.approval_id is not null and new.approval_id is distinct from old.approval_id) then
    raise exception 'what was asked for can''t be changed' using errcode = '42501';
  elsif new.status = 'blocked' and old.status not in ('blocked', 'authorized') then
    raise exception 'this cancellation needs an approval' using errcode = '42501';
  end if;
  -- "blocked" was authorized before; trying it again needs no new approval.
  if new.status = 'authorized' and (tg_op = 'INSERT' or old.status not in ('authorized', 'blocked'))
     and not app_has_perm(new.organization_id, 'orders:cancel')
     and not (new.kind = 'refusal' and app_has_perm(new.organization_id, 'orders:record_refusal'))
     and not exists (select 1 from approval_requests a
                      where a.id = new.approval_id and a.organization_id = new.organization_id and a.kind = 'order.cancel'
                        and a.subject_id::text = new.order_id::text and a.status = 'approved'
                        and a.decided_by is not null and a.decided_by is distinct from a.requested_by) then
    raise exception 'this cancellation needs an approval' using errcode = '42501';
  end if;
  if new.payment_disposition is not null and (tg_op = 'INSERT' or old.payment_disposition is distinct from new.payment_disposition)
     and not app_has_perm(new.organization_id, 'refunds:approve') then
    raise exception 'only who approves refunds may settle the money' using errcode = '42501';
  end if;
  return new;
end $$;

-- The order goes on: its question to the approver closes and its call opens
-- again, whoever closed the wish and whatever else they may change.
create or replace function trg_cancellation_closed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update approval_requests set status = 'cancelled', decided_at = now()
   where organization_id = new.organization_id and id = new.approval_id and status = 'pending';
  if new.closed_reason is distinct from 'replaced' then
    update cod_tasks t set status = 'needs_agent', outcome = null, resolved_at = null, next_attempt_at = null
      from orders o where o.id = t.order_id and o.status in ('pending', 'on_hold', 'validated')
       and t.organization_id = new.organization_id and t.order_id = new.order_id and t.status = 'resolved' and t.outcome = 'cancelled';
  end if;
  return null;
end $$;
drop trigger if exists order_cancellations_closed on order_cancellations;
create trigger order_cancellations_closed after update of status on order_cancellations for each row
  when (new.status in ('rejected', 'withdrawn') and old.status in ('waiting_approval', 'blocked', 'authorized'))
  execute function trg_cancellation_closed();

-- The right to edit orders never decides a cancellation, and no request starts decided.
drop policy if exists approval_requests_update on approval_requests;
create policy approval_requests_update on approval_requests for update
  using (kind <> 'order.cancel' and organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]))
  with check (kind <> 'order.cancel' and organization_id = any ((select app_perm_orgs('orders:update'))::uuid[]));
drop policy if exists approval_requests_start on approval_requests;
create policy approval_requests_start on approval_requests as restrictive for insert with check (status = 'pending');

-- ---- Supplier bills ---------------------------------------------------------
create or replace function trg_supplier_bill_step_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_user uuid := app_session_user();
        v_override boolean;
begin
  if v_user is null then return new; end if;
  if new.supplier_id <> old.supplier_id or new.total_minor <> old.total_minor or new.document_number <> old.document_number
     or new.body <> old.body or new.submitted_by is distinct from old.submitted_by then
    raise exception 'a submitted bill can''t be changed' using errcode = '42501';
  end if;
  if new.status = old.status then return new; end if;
  v_override := app_has_perm(new.organization_id, 'supplier_bills:override');
  if new.status = 'reviewed' then
    if old.status <> 'submitted' or not (v_override or (app_has_perm(new.organization_id, 'supplier_bills:review') and old.submitted_by is distinct from v_user)) then
      raise exception 'this bill needs another reviewer' using errcode = '42501';
    end if;
  elsif new.status = 'approved' then
    if old.status <> 'reviewed' or not (v_override or (app_has_perm(new.organization_id, 'supplier_bills:approve')
         and old.submitted_by is distinct from v_user and old.reviewed_by is distinct from v_user)) then
      raise exception 'this bill needs another approver' using errcode = '42501';
    end if;
  elsif old.status not in ('submitted', 'reviewed') then
    raise exception 'this bill was already decided' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists supplier_bill_drafts_guard on supplier_bill_drafts;
create trigger supplier_bill_drafts_guard before update on supplier_bill_drafts
  for each row execute function trg_supplier_bill_step_guard();

-- Under the approved rules, seeing finance reports is not enough to write on a supplier's account.
create or replace function trg_supplier_entry_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is not null
     and (select access_policy from organizations where id = new.organization_id) = 'approved'
     and not app_has_perm(new.organization_id,
           case when new.kind = 'bill' and new.reverses_id is null then 'supplier_bills:approve' else 'supplier_payments:record' end) then
    raise exception 'not allowed to write this on a supplier account' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists supplier_entries_guard on supplier_entries;
create trigger supplier_entries_guard before insert on supplier_entries
  for each row execute function trg_supplier_entry_guard();
revoke all on function trg_cancellation_guard(), trg_cancellation_closed(), trg_supplier_bill_step_guard(), trg_supplier_entry_guard()
  from public, anon, authenticated, ops_app;
