-- An order that leaves takes its stock with it, all lines or none.
--
-- Before, each reserved line was closed and taken off on-hand in separate
-- transactions, after the order was already "shipped". A failure in between
-- left stock counted that was no longer there, with nothing to put it right.
-- Same pattern as app_release_order_reservations (20261228000400).
set local lock_timeout = '5s';

create or replace function app_ship_order_reservations(
  p_org uuid, p_order uuid, p_actor_type text, p_actor_id uuid
) returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  shipped integer := 0;
begin
  -- Whoever may move an order (orders:write is any of the first three).
  if not app_is_privileged_context()
     and not app_has_any_perm(p_org, array['orders:create','orders:update','orders:cancel','shipments:manage']) then
    raise exception 'not allowed to ship this order''s stock' using errcode = '42501';
  end if;
  -- Only for an order that has left: this never ships anything by itself.
  perform 1 from orders
    where organization_id = p_org and id = p_order
      and status in ('shipped', 'out_for_delivery', 'delivered', 'returned_to_sender', 'closed');
  if not found then
    raise exception 'order % has not been shipped', p_order using errcode = '22023';
  end if;

  for r in
    select id, variant_id, location_id, quantity from stock_reservations
     where organization_id = p_org and order_id = p_order and status = 'active'
     order by variant_id, location_id, id
       for update
  loop
    update stock_reservations set status = 'released', released_at = now() where id = r.id;
    insert into stock_movements
      (id, organization_id, variant_id, location_id, bucket, delta, reason, reference, actor_type, actor_id, created_at)
    values
      (gen_random_uuid(), p_org, r.variant_id, r.location_id, 'reserved', -r.quantity,
       'RESERVATION_FULFILLED', r.id::text, p_actor_type, p_actor_id, now()),
      (gen_random_uuid(), p_org, r.variant_id, r.location_id, 'on_hand', -r.quantity,
       'ORDER_SHIPPED', p_order::text, p_actor_type, p_actor_id, now());
    insert into stock_balances (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
    values (gen_random_uuid(), p_org, r.variant_id, r.location_id, 'reserved', -r.quantity, now()),
           (gen_random_uuid(), p_org, r.variant_id, r.location_id, 'on_hand', -r.quantity, now())
    on conflict (variant_id, location_id, bucket)
    do update set quantity = stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at;
    shipped := shipped + 1;
  end loop;
  return shipped;
end $$;

revoke all on function app_ship_order_reservations(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function app_ship_order_reservations(uuid, uuid, text, uuid) to ops_app;

-- One open review per order for a lost or damaged parcel, like its siblings.
-- Said twice for one order: the oldest stays open.
update exceptions x set status = 'resolved', resolved_at = now(), resolution = 'auto: the same problem was open twice'
 where x.status = 'open' and x.reason_code = 'SHIPMENT_LOST'
   and exists (select 1 from exceptions y where y.organization_id = x.organization_id and y.order_id = x.order_id
                  and y.status = 'open' and y.reason_code = 'SHIPMENT_LOST' and (y.created_at, y.id) < (x.created_at, x.id));
create unique index if not exists exceptions_one_open_lost_parcel
  on exceptions (organization_id, order_id)
  where status = 'open' and reason_code = 'SHIPMENT_LOST';
