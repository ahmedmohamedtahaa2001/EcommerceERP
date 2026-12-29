-- Cancelling an order gives its reserved stock back, whoever cancels it.
--
-- Reservations are visible only to people assigned to their location. Someone
-- who may cancel orders but has no location (a manager, a sales agent) saw
-- none of them: the order was cancelled and its stock stayed reserved, with no
-- error. This function releases every active reservation of ONE order for
-- anyone who may cancel or change orders in that business, in one transaction.
-- The caller chooses neither the quantities nor the locations.
create or replace function app_release_order_reservations(
  p_org uuid, p_order uuid, p_actor_type text, p_actor_id uuid
) returns integer
language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  released integer := 0;
begin
  if not app_is_privileged_context()
     and not app_has_any_perm(p_org, array['orders:cancel','orders:update']) then
    raise exception 'not allowed to release this order''s stock' using errcode = '42501';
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
       'RESERVATION_RELEASED', r.id::text, p_actor_type, p_actor_id, now());
    insert into stock_balances (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
    values (gen_random_uuid(), p_org, r.variant_id, r.location_id, 'reserved', -r.quantity, now())
    on conflict (variant_id, location_id, bucket)
    do update set quantity = stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at;
    released := released + 1;
  end loop;
  return released;
end $$;

revoke all on function app_release_order_reservations(uuid, uuid, text, uuid) from public, anon, authenticated;
grant execute on function app_release_order_reservations(uuid, uuid, text, uuid) to ops_app;
