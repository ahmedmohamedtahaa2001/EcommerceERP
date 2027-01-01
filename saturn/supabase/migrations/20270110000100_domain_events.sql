-- One log of what happened in the business: `outbox_events`, which existed but
-- was hardly written and never read. Every important change of an order, call,
-- parcel, return, refund, payment, problem, ticket or customer's consent is
-- written here by the database itself, in the same transaction as the change:
-- both are saved or neither is, whichever program or screen made the change.
-- Flows and recipes find out from this log what happened, no longer from the
-- tables of the other domains. Tag rules still look at the orders themselves.
-- What each event means and holds: packages/contracts/src/domain-events.ts,
-- docs/architecture/events-and-automation.md.
--
--   event_version   of the payload's shape
--   aggregate       the thing it is about; order_id: the order it belongs to
--   source_id       the domain's own row that proves it. One event for a row
--                   and type, so writing it again changes nothing
--   occurred_at     when it happened (created_at: when it was written here)
--   correlation_id  the same for everything that followed from one beginning
--   causation_id    the automation run that caused it; empty: no automation did
--   quiet           why it is not news (a passed-over step, an old parcel, ...):
--                   it is on record but starts nothing
--   published_at    read, found sound, and open to automations
--   refused         not sound: why. It is in the dead letters and starts nothing
--
-- Payloads hold ids, states and codes only: no names, phones, texts or amounts.
-- Additive. The program before this one runs on it unchanged: it does not read
-- the new rows, except that its health page counts them as "not published".
-- Going back: the program before this one does not know the new starts and
-- steps. First, still with this program, pause the flows that use them and
-- stop their runs:
--   select f.id, f.name, f.status from flows f join flow_versions v on v.flow_id = f.id, jsonb_array_elements(v.graph -> 'nodes') n
--    where n ->> 'kind' in ('open_call', 'open_ticket', 'request_refund')
--       or n #>> '{config,type}' in ('order_edited','call_opened','call_assigned','return_status','refund_status','payment_partial','ticket_opened','ticket_status');
-- Then put the old program back. To stop writing the log as well:
--   do $$ declare t record; begin for t in select tgname, tgrelid::regclass as tab from pg_trigger where tgname like 'event\_%' and not tgisinternal
--   loop execute format('drop trigger %I on %s', t.tgname, t.tab); end loop; end $$;
-- The columns, the rows and the index may stay.

set local lock_timeout = '5s';

alter table outbox_events
  add column if not exists event_version integer not null default 1,
  add column if not exists producer text,
  add column if not exists aggregate_type text,
  add column if not exists aggregate_id uuid,
  add column if not exists order_id uuid,
  add column if not exists source_id uuid,
  add column if not exists occurred_at timestamptz,
  add column if not exists correlation_id uuid,
  add column if not exists causation_id uuid,
  add column if not exists quiet text,
  add column if not exists refused text;

create unique index if not exists outbox_events_source_key on outbox_events (organization_id, event_type, source_id) where source_id is not null;
-- What automations look for, every minute and after every change.
create index if not exists outbox_events_news_idx on outbox_events (organization_id, event_type, occurred_at) where quiet is null;
create index if not exists outbox_events_order_idx on outbox_events (organization_id, order_id, occurred_at desc) where order_id is not null;
create index if not exists outbox_events_correlation_idx on outbox_events (organization_id, correlation_id) where correlation_id is not null;
create index if not exists outbox_events_to_read_idx on outbox_events (organization_id, created_at) where published_at is null and refused is null;

-- Any member could read, change and delete the log. Now only who reads orders
-- reads it, and nobody signed in changes it or writes an event of a domain.
drop policy if exists outbox_events_read on outbox_events;
create policy outbox_events_read on outbox_events for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
drop policy if exists outbox_events_insert on outbox_events;
create policy outbox_events_insert on outbox_events for insert
  with check (producer is null and event_type in ('product.created', 'product.deleted', 'exception.overdue') and organization_id = any ((select app_member_orgs())::uuid[]));
drop policy if exists outbox_events_update on outbox_events;
drop policy if exists outbox_events_delete on outbox_events;

-- A run knows the event it came from and what it belongs to.
alter table flow_runs add column if not exists event_id uuid;
alter table flow_runs add column if not exists correlation_id uuid;
create index if not exists flow_runs_correlation_idx on flow_runs (organization_id, correlation_id) where correlation_id is not null;
create index if not exists flow_runs_event_idx on flow_runs (event_id) where event_id is not null;

-- Asked for twice by the same step of the same run: made once.
alter table tickets add column if not exists request_key text;
create unique index if not exists tickets_request_key on tickets (organization_id, request_key) where request_key is not null;
alter table refunds add column if not exists request_key text;
create unique index if not exists refunds_request_key on refunds (organization_id, request_key) where request_key is not null;

-- ---------------------------------------------------------------------------
-- The one way an event is written.
-- ---------------------------------------------------------------------------
create or replace function emit_domain_event(
  p_org uuid, p_type text, p_producer text, p_aggregate_type text, p_aggregate_id uuid, p_order_id uuid,
  p_payload jsonb, p_source_id uuid default null, p_occurred_at timestamptz default null, p_quiet text default null
) returns void
language sql security definer set search_path = public as $$
  insert into outbox_events (id, organization_id, event_type, producer, aggregate_type, aggregate_id, order_id, payload, source_id, occurred_at, quiet, correlation_id, causation_id)
  select n.id, p_org, p_type, p_producer, p_aggregate_type, p_aggregate_id, p_order_id, jsonb_strip_nulls(p_payload),
         coalesce(p_source_id, n.id), coalesce(p_occurred_at, now()), p_quiet,
         coalesce(nullif(current_setting('app.correlation_id', true), '')::uuid, n.id), nullif(current_setting('app.causation_id', true), '')::uuid
    from (select gen_random_uuid() as id) n
   -- A business that is being deleted has no news.
   where exists (select 1 from organizations where id = p_org)
  on conflict (organization_id, event_type, source_id) where source_id is not null do nothing;
$$;
revoke all on function emit_domain_event(uuid, text, text, text, uuid, uuid, jsonb, uuid, timestamptz, text) from public, anon, authenticated;
grant execute on function emit_domain_event(uuid, text, text, text, uuid, uuid, jsonb, uuid, timestamptz, text) to ops_app;

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------
create or replace function trg_event_order_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'order.created', 'sales', 'order', new.id, new.id,
    -- Free text in the domain: an unusual one must not make the event unreadable.
    jsonb_build_object('channel', coalesce(nullif(left(new.channel, 60), ''), 'unknown')), new.id, new.created_at);
  return null;
end $$;
create or replace trigger event_order_created after insert on orders for each row execute function trg_event_order_created();

create or replace function trg_event_order_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'order.status_changed', 'sales', 'order', new.order_id, new.order_id,
    jsonb_build_object('from', new.from_status, 'to', new.to_status, 'by', new.source), new.id, new.created_at,
    -- Steps passed over on the way never happened on their own.
    case when coalesce(new.metadata ->> 'implied', 'false') = 'true' then 'implied' end);
  return null;
end $$;
create or replace trigger event_order_status after insert on order_events for each row when (new.to_status is not null) execute function trg_event_order_status();

-- The store's own time is put right after an import: the event follows its row.
create or replace function trg_event_time_corrected() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update outbox_events set occurred_at = new.created_at
   where organization_id = new.organization_id and event_type = tg_argv[0] and source_id = new.id and occurred_at is distinct from new.created_at;
  return null;
end $$;
create or replace trigger event_order_time after update of created_at on orders for each row when (old.created_at is distinct from new.created_at)
  execute function trg_event_time_corrected('order.created');
create or replace trigger event_order_status_time after update of created_at on order_events for each row when (old.created_at is distinct from new.created_at and new.to_status is not null)
  execute function trg_event_time_corrected('order.status_changed');

-- ---------------------------------------------------------------------------
-- Calls
-- ---------------------------------------------------------------------------
create or replace function trg_event_call_task() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- A task can outlive its order, and then there is nothing to tell.
  if not exists (select 1 from orders where id = new.order_id) then return null; end if;
  if tg_op = 'INSERT' then
    perform emit_domain_event(new.organization_id, 'call_task.created', 'sales', 'call_task', new.id, new.order_id, jsonb_build_object('status', new.status), new.id, new.created_at);
    return null;
  end if;
  if new.status is distinct from old.status then
    perform emit_domain_event(new.organization_id, 'call_task.status_changed', 'sales', 'call_task', new.id, new.order_id,
      jsonb_build_object('from', old.status, 'to', new.status, 'outcome', case when new.status = 'resolved' then new.outcome end));
  end if;
  -- Given back is an event of its own (below).
  if new.assigned_to is distinct from old.assigned_to and new.assigned_to is not null then
    perform emit_domain_event(new.organization_id, 'call_task.assigned', 'sales', 'call_task', new.id, new.order_id, jsonb_build_object('userId', new.assigned_to));
  end if;
  return null;
end $$;
create or replace trigger event_call_task_created after insert on cod_tasks for each row execute function trg_event_call_task();
create or replace trigger event_call_task_changed after update on cod_tasks for each row
  when (old.status is distinct from new.status or old.assigned_to is distinct from new.assigned_to) execute function trg_event_call_task();

create or replace function trg_event_call_recorded() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'call.recorded', 'sales', 'call_task', new.task_id, (select order_id from cod_tasks where id = new.task_id),
    jsonb_build_object('channel', new.channel, 'outcome', new.outcome, 'followUp', new.next_attempt_at is not null), new.id, new.created_at);
  return null;
end $$;
create or replace trigger event_call_recorded after insert on cod_attempts for each row execute function trg_event_call_recorded();

-- Same as before, and on the log too. `flow_signals` stays for the program
-- before this one; both carry the same id, so a flow starts once whichever reads it.
create or replace function trg_signal_call_released() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid := gen_random_uuid();
begin
  -- A task can outlive its order, and deleting an account gives nobody back.
  if not exists (select 1 from orders o where o.id = new.order_id) or not exists (select 1 from users u where u.id = old.assigned_to) then return null; end if;
  insert into flow_signals (id, organization_id, kind, order_id)
  select v_id, new.organization_id, 'call_released', new.order_id
   where exists (select 1 from flows f where f.organization_id = new.organization_id and f.status = 'published' and f.trigger_type = 'call_released');
  perform emit_domain_event(new.organization_id, 'call_task.released', 'sales', 'call_task', new.id, new.order_id, '{}', v_id);
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Parcels
-- ---------------------------------------------------------------------------
create or replace function trg_event_shipment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform emit_domain_event(new.organization_id, 'shipment.created', 'fulfillment', 'shipment', new.id, new.order_id,
      jsonb_build_object('carrier', new.carrier, 'link', new.link_method), new.id, new.created_at, case when new.link_method = 'manual' then 'linked_by_hand' end);
  else
    update outbox_events set quiet = 'linked_by_hand' where organization_id = new.organization_id and event_type = 'shipment.created' and source_id = new.id;
  end if;
  return null;
end $$;
create or replace trigger event_shipment_created after insert on shipments for each row execute function trg_event_shipment();
-- How a parcel was found is written a moment after it: an old one linked by a person is no news.
create or replace trigger event_shipment_linked after update of link_method on shipments for each row
  when (old.link_method is distinct from new.link_method and new.link_method = 'manual') execute function trg_event_shipment();

create or replace function trg_event_shipment_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_order uuid;
  v_before text;
begin
  select order_id into v_order from shipments where id = new.shipment_id;
  select p.status into v_before from shipment_events p
   where p.shipment_id = new.shipment_id and (p.occurred_at, p.created_at, p.id) < (new.occurred_at, new.created_at, new.id)
   order by p.occurred_at desc, p.created_at desc, p.id desc limit 1;
  perform emit_domain_event(new.organization_id, 'shipment.status_changed', 'fulfillment', 'shipment', new.shipment_id, v_order,
    jsonb_build_object('from', v_before, 'to', new.status), new.id, least(new.occurred_at, new.created_at),
    -- The courier may say the same again: only a change is news.
    case when v_before is not distinct from new.status then 'repeated' end);
  -- News that comes late can change what the next one was: a repetition or not.
  update outbox_events e set quiet = case when n.status is distinct from new.status then null else 'repeated' end, payload = e.payload || jsonb_build_object('from', new.status)
    from (select x.id, x.status from shipment_events x where x.shipment_id = new.shipment_id and (x.occurred_at, x.created_at, x.id) > (new.occurred_at, new.created_at, new.id)
           order by x.occurred_at, x.created_at, x.id limit 1) n
   where e.organization_id = new.organization_id and e.event_type = 'shipment.status_changed' and e.source_id = n.id and (e.quiet is null or e.quiet = 'repeated');
  -- A parcel is as old as the first thing the courier says about it.
  update outbox_events set occurred_at = new.occurred_at
   where organization_id = new.organization_id and event_type = 'shipment.created' and source_id = new.shipment_id and occurred_at > new.occurred_at;
  return null;
end $$;
create or replace trigger event_shipment_status after insert on shipment_events for each row execute function trg_event_shipment_status();

create or replace function trg_event_shipment_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'shipment.request_changed', 'fulfillment', 'shipment_request', new.id, new.order_id,
    jsonb_build_object('from', case when tg_op = 'UPDATE' then old.status end, 'to', new.status));
  return null;
end $$;
create or replace trigger event_shipment_requested after insert on shipment_requests for each row execute function trg_event_shipment_request();
create or replace trigger event_shipment_request_changed after update of status on shipment_requests for each row
  when (old.status is distinct from new.status) execute function trg_event_shipment_request();

-- ---------------------------------------------------------------------------
-- Returns and refunds
-- ---------------------------------------------------------------------------
create or replace function trg_event_return() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    -- A parcel refused at the door is written down as a return too, but nobody asked for one.
    perform emit_domain_event(new.organization_id, case when new.kind = 'refused' then 'return.refused_parcel_received' else 'return.requested' end,
      'fulfillment', 'return', new.id, new.order_id, jsonb_build_object('reason', new.reason_code), new.id, new.created_at);
  else
    perform emit_domain_event(new.organization_id, 'return.status_changed', 'fulfillment', 'return', new.id, new.order_id,
      jsonb_build_object('from', old.status, 'to', new.status, 'kind', new.kind,
        'outcomes', case when new.status in ('inspected', 'dispositioned') then
          (select jsonb_agg(distinct i.outcome) from return_inspections i where i.organization_id = new.organization_id and i.return_id = new.id) end));
  end if;
  return null;
end $$;
create or replace trigger event_return_created after insert on returns for each row execute function trg_event_return();
create or replace trigger event_return_status after update of status on returns for each row when (old.status is distinct from new.status) execute function trg_event_return();

create or replace function trg_event_refund() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'refund.status_changed', 'fulfillment', 'refund', new.id, new.order_id,
    jsonb_build_object('from', case when tg_op = 'UPDATE' then old.status end, 'to', new.status, 'returnId', new.return_id));
  return null;
end $$;
create or replace trigger event_refund_requested after insert on refunds for each row execute function trg_event_refund();
create or replace trigger event_refund_status after update of status on refunds for each row when (old.status is distinct from new.status) execute function trg_event_refund();

-- ---------------------------------------------------------------------------
-- Payments. Only what the payment itself says: never read from a parcel.
-- ---------------------------------------------------------------------------
create or replace function trg_event_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_body jsonb := jsonb_build_object('method', new.method, 'from', case when tg_op = 'UPDATE' then old.status end, 'to', new.status);
begin
  if tg_op = 'UPDATE' and old.status = 'collected' then
    -- Taken back: no longer true, so it starts nothing. Collected again, it is told again; a flow that had it already does not start twice.
    update outbox_events set quiet = 'withdrawn', source_id = null where organization_id = new.organization_id and event_type = 'payment.collected' and source_id = new.id;
  end if;
  if new.status = 'collected' and new.method = 'cod' then
    -- Money on delivery that is in: proven by the payment, at the time the payment says.
    perform emit_domain_event(new.organization_id, 'payment.collected', 'finance', 'payment', new.id, new.order_id, jsonb_build_object('method', new.method), new.id, new.collected_at);
  end if;
  if tg_op = 'UPDATE' or new.status <> 'pending' then
    perform emit_domain_event(new.organization_id, 'payment.status_changed', 'finance', 'payment', new.id, new.order_id, v_body);
  end if;
  return null;
end $$;
create or replace trigger event_payment_created after insert on payments for each row execute function trg_event_payment();
create or replace trigger event_payment_status after update on payments for each row when (old.status is distinct from new.status) execute function trg_event_payment();

-- ---------------------------------------------------------------------------
-- Problems
-- ---------------------------------------------------------------------------
create or replace function trg_event_problem() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform emit_domain_event(new.organization_id, 'problem.opened', 'sales', 'problem', new.id, new.order_id, jsonb_build_object('reason', new.reason_code), new.id, new.created_at,
      case when new.metadata ->> 'historical' = 'true' then 'historical'
           -- What automations open themselves starts nothing, or two could wake each other for ever.
           when new.reason_code like 'FLOW\_%' then 'opened_by_automation' end);
  else
    perform emit_domain_event(new.organization_id, 'problem.resolved', 'sales', 'problem', new.id, new.order_id, jsonb_build_object('reason', new.reason_code, 'outcome', new.outcome));
  end if;
  return null;
end $$;
create or replace trigger event_problem_opened after insert on exceptions for each row execute function trg_event_problem();
create or replace trigger event_problem_resolved after update of status on exceptions for each row
  when (old.status is distinct from new.status and new.status = 'resolved') execute function trg_event_problem();

-- ---------------------------------------------------------------------------
-- Customers: tickets, messages, consent. Never their words or their number.
-- ---------------------------------------------------------------------------
create or replace function trg_event_ticket() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform emit_domain_event(new.organization_id, 'ticket.opened', 'support', 'ticket', new.id, new.order_id,
      jsonb_build_object('type', coalesce(nullif(left(new.type, 60), ''), 'unknown'), 'priority', new.priority, 'customerId', new.customer_id), new.id, new.created_at);
  else
    perform emit_domain_event(new.organization_id, 'ticket.status_changed', 'support', 'ticket', new.id, new.order_id,
      jsonb_build_object('type', coalesce(nullif(left(new.type, 60), ''), 'unknown'), 'from', old.status, 'to', new.status, 'customerId', new.customer_id));
  end if;
  return null;
end $$;
create or replace trigger event_ticket_opened after insert on tickets for each row execute function trg_event_ticket();
create or replace trigger event_ticket_status after update of status on tickets for each row when (old.status is distinct from new.status) execute function trg_event_ticket();

create or replace function trg_event_message_read() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'customer.message_read', 'integration', 'message', null, new.order_id, jsonb_build_object('channel', 'whatsapp', 'readBy', new.read_by));
  return null;
end $$;
create or replace trigger event_message_read after update of done_at on inbound_messages for each row
  when (old.done_at is null and new.done_at is not null) execute function trg_event_message_read();

create or replace function trg_event_consent() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform emit_domain_event(new.organization_id, 'customer.consent_changed', 'customers', 'customer', new.customer_id, null,
    jsonb_build_object('channel', coalesce(nullif(left(new.channel, 60), ''), 'unknown'), 'purpose', coalesce(nullif(left(new.purpose, 60), ''), 'unknown'), 'granted', new.granted), new.id, new.granted_at);
  return null;
end $$;
create or replace trigger event_consent_changed after insert on consents for each row execute function trg_event_consent();

create or replace function trg_event_opted_out() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- The number itself stays where it is; here only whose it is, if we know.
  perform emit_domain_event(new.organization_id, 'customer.opted_out', 'customers', 'customer',
    (select id from customers where organization_id = new.organization_id and phone in (new.phone, '+' || new.phone) limit 1), null,
    jsonb_build_object('source', new.source), new.id, new.created_at);
  return null;
end $$;
create or replace trigger event_opted_out after insert on marketing_opt_outs for each row execute function trg_event_opted_out();

do $$ declare f record; begin
  for f in select oid::regprocedure as name from pg_proc where pronamespace = 'public'::regnamespace and (proname like 'trg\_event\_%' or proname = 'trg_signal_call_released')
  loop execute format('revoke all on function %s from public, anon, authenticated, ops_app', f.name); end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The last day, so that nothing is missed when automations change over from the
-- domains' tables to the log. Same ids as before: nothing starts twice.
-- ---------------------------------------------------------------------------
do $$
declare since timestamptz := now() - interval '25 hours';
begin
  perform emit_domain_event(organization_id, 'order.created', 'sales', 'order', id, id, jsonb_build_object('channel', coalesce(nullif(left(channel, 60), ''), 'unknown')), id, created_at) from orders where created_at > since;
  perform emit_domain_event(organization_id, 'order.status_changed', 'sales', 'order', order_id, order_id, jsonb_build_object('from', from_status, 'to', to_status, 'by', source), id, created_at,
      case when coalesce(metadata ->> 'implied', 'false') = 'true' then 'implied' end)
    from order_events where created_at > since and to_status is not null;
  perform emit_domain_event(a.organization_id, 'call.recorded', 'sales', 'call_task', a.task_id, t.order_id, jsonb_build_object('channel', a.channel, 'outcome', a.outcome, 'followUp', a.next_attempt_at is not null), a.id, a.created_at)
    from cod_attempts a join cod_tasks t on t.id = a.task_id where a.created_at > since;
  perform emit_domain_event(organization_id, 'call_task.released', 'sales', 'call_task', null, order_id, '{}', id, created_at) from flow_signals where kind = 'call_released' and created_at > since;
  perform emit_domain_event(s.organization_id, 'shipment.created', 'fulfillment', 'shipment', s.id, s.order_id, jsonb_build_object('carrier', s.carrier, 'link', s.link_method), s.id,
      least(s.created_at, (select min(e.occurred_at) from shipment_events e where e.shipment_id = s.id)), case when s.link_method = 'manual' then 'linked_by_hand' end)
    from shipments s where s.created_at > since;
  perform emit_domain_event(x.organization_id, 'shipment.status_changed', 'fulfillment', 'shipment', x.shipment_id, s.order_id, jsonb_build_object('from', b.status, 'to', x.status), x.id,
      least(x.occurred_at, x.created_at), case when b.status is not distinct from x.status then 'repeated' end)
    from shipment_events x join shipments s on s.id = x.shipment_id
    left join lateral (select p.status from shipment_events p where p.shipment_id = x.shipment_id and (p.occurred_at, p.created_at, p.id) < (x.occurred_at, x.created_at, x.id)
                        order by p.occurred_at desc, p.created_at desc, p.id desc limit 1) b on true
   where x.created_at > since;
  perform emit_domain_event(organization_id, case when kind = 'refused' then 'return.refused_parcel_received' else 'return.requested' end, 'fulfillment', 'return', id, order_id,
      jsonb_build_object('reason', reason_code), id, created_at) from returns where created_at > since;
  perform emit_domain_event(organization_id, 'payment.collected', 'finance', 'payment', id, order_id, jsonb_build_object('method', method), id, collected_at)
    from payments where method = 'cod' and status = 'collected' and collected_at > since;
  perform emit_domain_event(organization_id, 'problem.opened', 'sales', 'problem', id, order_id, jsonb_build_object('reason', reason_code), id, created_at,
      case when metadata ->> 'historical' = 'true' then 'historical' when reason_code like 'FLOW\_%' then 'opened_by_automation' end)
    from exceptions where created_at > since;
end $$;
