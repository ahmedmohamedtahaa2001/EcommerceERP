-- Everything a person can change in SATURN that Shopify also holds reaches
-- Shopify (Shopify's own changes already reach SATURN through the sync):
--
--   product        a product a person saved whose immediate send failed
--                  (a sync was running, Shopify was down…), retried by the
--                  "edits" step instead of being lost
--   order_address  an imported order's delivery address edited by a person
--   order_lines    an imported order's items edited by a person
--   stock          now every stock change a person makes at a Shopify
--                  location: goods received, transfers and restocked returns
--                  too, not only manual adjustments. Shipping an order is
--                  left out: Shopify lowers its stock itself when the order
--                  is fulfilled there.
--
-- As before, background work runs without a signed-in session, so the sync
-- taking Shopify's copy never queues anything.

alter table shopify_pending_writes drop constraint if exists shopify_pending_writes_kind_check;
alter table shopify_pending_writes add constraint shopify_pending_writes_kind_check
  check (kind in ('order', 'stock', 'customer', 'cost', 'product', 'order_address', 'order_lines'));

create or replace function trg_queue_stock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.actor_type = 'user' and new.bucket = 'on_hand' and new.delta <> 0
     and new.reason <> 'ORDER_SHIPPED'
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

-- Delivery address of an imported order, edited by a person.
create or replace function trg_queue_order_address() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_order uuid;
begin
  if app_session_user() is null then
    return new;
  end if;
  select o.id into v_order
    from orders o
    join shopify_order_imports i
      on i.organization_id = o.organization_id and i.order_id = o.id and i.status = 'imported'
   where o.organization_id = new.organization_id and o.address_id = new.id
   limit 1;
  if v_order is not null then
    perform queue_shopify_write(new.organization_id, 'order_address', v_order, '{}'::jsonb, app_session_user());
  end if;
  return new;
end $$;
drop trigger if exists queue_shopify_order_address on addresses;
create trigger queue_shopify_order_address after update on addresses
  for each row
  when (old.line1 is distinct from new.line1 or old.line2 is distinct from new.line2
        or old.city is distinct from new.city or old.raw_governorate is distinct from new.raw_governorate)
  execute function trg_queue_order_address();

-- Items of an imported order, edited by a person.
create or replace function trg_queue_order_lines() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_row order_lines;
begin
  v_row := coalesce(new, old);
  if app_session_user() is not null
     and exists (select 1 from shopify_order_imports i
                  where i.organization_id = v_row.organization_id and i.order_id = v_row.order_id
                    and i.status = 'imported') then
    perform queue_shopify_write(v_row.organization_id, 'order_lines', v_row.order_id, '{}'::jsonb, app_session_user());
  end if;
  return null;
end $$;
drop trigger if exists queue_shopify_order_lines on order_lines;
create trigger queue_shopify_order_lines after insert or update or delete on order_lines
  for each row execute function trg_queue_order_lines();
