-- Shopify and Bosta are the source of truth: the sync only reads them.
-- What a PERSON changes in SATURN still goes to Shopify. Those changes are
-- recorded here by triggers, and the sync sends exactly these, nothing else.
--
-- A change counts as a person's when:
--   order status   an order_events status change with actor_type = 'user'
--                  (Shopify pulls and carrier/Bosta updates record no actor)
--   stock          a manual adjustment by a user (count, damage, loss, found,
--                  correction) at a Shopify location, not the stock sync's own
--   customer       an edit made in a signed-in session
--   cost           a new cost entered in a signed-in session
-- Background work (sync, webhooks, scheduler) runs without a signed-in
-- session, so it never queues anything.

create table if not exists shopify_pending_writes (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  kind            text not null check (kind in ('order', 'stock', 'customer', 'cost')),
  entity_id       uuid not null,
  detail          jsonb not null default '{}'::jsonb,
  requested_by    uuid,
  created_at      timestamptz not null default now(),
  done_at         timestamptz,
  attempts        integer not null default 0,
  last_error      text
);

create index if not exists shopify_pending_writes_open_idx
  on shopify_pending_writes (organization_id, created_at) where done_at is null;
-- One open entry per record (stock entries carry a delta each, so not merged).
create unique index if not exists shopify_pending_writes_one_open
  on shopify_pending_writes (organization_id, kind, entity_id)
  where done_at is null and kind <> 'stock';

alter table shopify_pending_writes enable row level security;
drop policy if exists shopify_pending_writes_read on shopify_pending_writes;
create policy shopify_pending_writes_read on shopify_pending_writes for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
revoke all on shopify_pending_writes from public, anon, authenticated;
grant select on shopify_pending_writes to ops_app;

-- The signed-in user of this database session, or null for background work.
create or replace function app_session_user() returns uuid
language sql stable set search_path = public as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub', '')::uuid
$$;

create or replace function queue_shopify_write(
  p_org uuid, p_kind text, p_entity uuid, p_detail jsonb, p_by uuid
) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Only stores linked to Shopify have anything to send.
  if not exists (select 1 from shopify_connections
                  where organization_id = p_org and active and auth_type is not null) then
    return;
  end if;
  if p_kind = 'stock' then
    insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by)
    values (p_org, p_kind, p_entity, coalesce(p_detail, '{}'::jsonb), p_by);
  else
    insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by)
    values (p_org, p_kind, p_entity, coalesce(p_detail, '{}'::jsonb), p_by)
    on conflict (organization_id, kind, entity_id) where done_at is null and kind <> 'stock'
    do nothing;
  end if;
end $$;

-- Order status changed by a person.
create or replace function trg_queue_order_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.event_type = 'status_changed' and new.actor_type = 'user'
     and exists (select 1 from shopify_order_imports i
                  where i.organization_id = new.organization_id and i.order_id = new.order_id
                    and i.status = 'imported') then
    perform queue_shopify_write(new.organization_id, 'order', new.order_id,
      jsonb_build_object('to', new.to_status), new.actor_id);
  end if;
  return new;
end $$;
drop trigger if exists queue_shopify_order_status on order_events;
create trigger queue_shopify_order_status after insert on order_events
  for each row execute function trg_queue_order_status();

-- Stock counted or corrected by a person at a Shopify location.
create or replace function trg_queue_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.actor_type = 'user' and new.bucket = 'on_hand' and new.delta <> 0
     and new.reason in ('COUNT_VARIANCE', 'DAMAGE', 'LOSS', 'FOUND', 'CORRECTION')
     and coalesce(new.reference, '') <> 'shopify-stock-sync'
     and app_session_user() is not null
     and exists (select 1 from locations l
                  where l.id = new.location_id and l.code like 'SHOPIFY-%') then
    perform queue_shopify_write(new.organization_id, 'stock', new.variant_id,
      jsonb_build_object('delta', new.delta, 'location_id', new.location_id, 'movement_id', new.id),
      new.actor_id);
  end if;
  return new;
end $$;
drop trigger if exists queue_shopify_stock on stock_movements;
create trigger queue_shopify_stock after insert on stock_movements
  for each row execute function trg_queue_stock();

-- Customer edited by a person (name, email or phone).
create or replace function trg_queue_customer() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is not null
     and (new.full_name is distinct from old.full_name
          or new.email is distinct from old.email
          or new.phone is distinct from old.phone) then
    perform queue_shopify_write(new.organization_id, 'customer', new.id, '{}'::jsonb, app_session_user());
  end if;
  return new;
end $$;
drop trigger if exists queue_shopify_customer on customers;
create trigger queue_shopify_customer after update on customers
  for each row execute function trg_queue_customer();

-- Cost per item entered by a person.
create or replace function trg_queue_cost() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is not null then
    perform queue_shopify_write(new.organization_id, 'cost', new.variant_id,
      jsonb_build_object('cost', new.unit_cost_minor), app_session_user());
  end if;
  return new;
end $$;
drop trigger if exists queue_shopify_cost on variant_costs;
create trigger queue_shopify_cost after insert on variant_costs
  for each row execute function trg_queue_cost();
