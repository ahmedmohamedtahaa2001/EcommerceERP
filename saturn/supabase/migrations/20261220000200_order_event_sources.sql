-- Order timeline: each event says WHO or WHAT caused it, and steps nobody
-- took (the state machine walks through them when a courier reports a later
-- state) are marked as implied instead of looking like a real action.
-- Also keeps Shopify's payment status per order, for the orders filter.
-- Additive; existing events keep their times. Read-only toward Shopify.

alter table order_events
  add column if not exists source text,
  add column if not exists metadata jsonb not null default '{}'::jsonb,
  add column if not exists recorded_at timestamptz not null default clock_timestamp();

comment on column order_events.source is
  'Who or what caused the event: user, api_key, shopify, carrier, customer, automation, system.';
comment on column order_events.metadata is
  '{"implied": true} for a status step the order only passed through on the way to a later one; carrier/Shopify details.';
comment on column order_events.recorded_at is
  'When SATURN wrote the event; created_at is when it happened (e.g. Shopify''s or the courier''s time).';

alter table order_events drop constraint if exists order_events_source_check;
alter table order_events add constraint order_events_source_check
  check (source is null or source in ('user', 'api_key', 'shopify', 'carrier', 'customer', 'automation', 'system'));

-- Existing rows: best known write time is their current time.
update order_events set recorded_at = created_at where recorded_at > created_at;

-- Existing events: the source follows from what each one recorded.
update order_events e
   set source = case
         when e.actor_type in ('user', 'api_key') then e.actor_type
         when e.actor_type = 'playbook' then 'automation'
         when e.note like 'Synced from Shopify%' then 'shopify'
         when e.note like 'Bosta:%' then 'carrier'
         when e.note = 'Customer answered the confirmation' then 'customer'
         when e.from_status is null and e.to_status = 'pending' and o.channel = 'shopify' then 'shopify'
         else 'system'
       end
  from orders o
 where o.id = e.order_id and o.organization_id = e.organization_id
   and e.source is null;

-- Bosta steps written before: when one tracking update walked the order
-- through several states, every step but the last was implied (same note,
-- written together). Mark them so the timeline stops presenting, say, a
-- "confirmed" step nobody took.
update order_events e
   set metadata = e.metadata || '{"implied": true}'::jsonb
 where e.source = 'carrier'
   and e.event_type = 'status_changed'
   and exists (
     select 1 from order_events later
      where later.organization_id = e.organization_id
        and later.order_id = e.order_id
        and later.event_type = 'status_changed'
        and later.note = e.note
        and later.from_status = e.to_status
        and later.created_at >= e.created_at
        and later.created_at < e.created_at + interval '5 seconds');

-- Shopify's payment status ("paid", "pending", "refunded", "voided"…). The
-- stored payload kept only the value from the first import; the sync now
-- refreshes this column each time it reads the order.
alter table shopify_order_imports
  add column if not exists financial_status text;

update shopify_order_imports
   set financial_status = lower(payload->>'financial_status')
 where financial_status is null and payload ? 'financial_status';

create or replace function trg_shopify_import_financial_status() returns trigger
language plpgsql as $$
begin
  if new.financial_status is null and new.payload ? 'financial_status' then
    new.financial_status := lower(new.payload->>'financial_status');
  end if;
  return new;
end;
$$;

drop trigger if exists shopify_import_financial_status on shopify_order_imports;
create trigger shopify_import_financial_status before insert on shopify_order_imports
  for each row execute function trg_shopify_import_financial_status();

create index if not exists shopify_order_imports_financial_idx
  on shopify_order_imports (organization_id, financial_status) where order_id is not null;

-- Orders with a team note (orders filter).
create index if not exists order_events_notes_idx
  on order_events (organization_id, order_id) where event_type = 'note' and actor_type = 'user';

-- Courier steps carried the moment the sync noticed them (e.g. 10 Dec for a
-- return Bosta reported on 11 Nov). Bosta's own time is in shipment_events:
-- take it, kept between the order's placing and the time it was written.
update order_events e
   set created_at = x.new_at
  from (
    select c.id, greatest(o.created_at, least(c.created_at, t.occurred_at)) as new_at
      from order_events c
      join orders o on o.id = c.order_id and o.organization_id = c.organization_id
      cross join lateral (
        select se.occurred_at
          from shipments s
          join shipment_events se on se.shipment_id = s.id and se.organization_id = s.organization_id
         where s.organization_id = c.organization_id and s.order_id = c.order_id
           and se.status = c.to_status
           and se.created_at <= c.created_at + interval '1 minute'
         order by se.created_at desc
         limit 1
      ) t
     where c.source = 'carrier' and c.event_type = 'status_changed'
       and t.occurred_at is not null
  ) x
 where e.id = x.id
   and e.created_at is distinct from x.new_at;
