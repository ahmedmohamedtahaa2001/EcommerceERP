-- Orders: what an order holds, where it stands with its store, and lines that
-- can be linked to the right product. Only adds; nothing existing is changed.
set local lock_timeout = '5s';

-- What one order holds now, per product and place. Reservations are visible
-- only to people assigned to their location, so somebody without one was told
-- "holds nothing", and could hold the same goods twice or change held items.
-- Says numbers only, to whoever may see the order.
create or replace function app_order_held_stock(p_org uuid, p_order uuid)
returns table (variant_id uuid, location_id uuid, quantity integer)
language sql stable security definer set search_path = public as $$
  select r.variant_id, r.location_id, sum(r.quantity)::int
    from stock_reservations r
   where r.organization_id = p_org and r.order_id = p_order and r.status = 'active'
     and (app_is_privileged_context() or app_has_any_perm(p_org, array['orders:read','orders:create','orders:update','orders:cancel']))
   group by 1, 2
$$;
revoke all on function app_order_held_stock(uuid, uuid) from public, anon, authenticated;
grant execute on function app_order_held_stock(uuid, uuid) to ops_app;

-- Holds exactly what an order's lines need, at one place: what it holds already
-- counts, a hold that no longer fits is replaced, and all of it happens or
-- nothing does. Called in the transaction that moves the order, so an order is
-- never validated without its stock, nor stock held for an order that did not
-- move. A definer, like app_release_order_reservations, to see what the order holds
-- anywhere; new stock is held only where the person is assigned, as the row
-- policies of reservations say. Keeping what is held already needs no place.
-- SH001 no such place, SH004 not this person's place, SH002 the lines are not the ones that were checked,
-- SH003 not enough (detail: available/needed).
create or replace function app_hold_order_stock(
  p_org uuid, p_order uuid, p_location uuid, p_checked jsonb, p_ttl_seconds integer, p_actor_type text, p_actor_id uuid
) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  n record;
  v_free integer;
  v_id uuid;
begin
  if not app_is_privileged_context()
     and not app_has_any_perm(p_org, array['orders:create','orders:update','orders:cancel']) then
    raise exception 'not allowed to hold stock for this order' using errcode = '42501';
  end if;
  perform 1 from locations where id = p_location and organization_id = p_org;
  if not found then
    raise exception 'no such location' using errcode = 'SH001';
  end if;
  perform 1 from orders where organization_id = p_org and id = p_order for update;
  if (select coalesce(jsonb_object_agg(variant_id, q), '{}'::jsonb)
        from (select variant_id, sum(quantity)::int as q from order_lines
               where organization_id = p_org and order_id = p_order group by 1) l) <> p_checked then
    raise exception 'the items changed' using errcode = 'SH002';
  end if;
  if not exists (
    (select (k.key)::uuid, p_location, (k.value)::int from jsonb_each_text(p_checked) k
     except select * from app_order_held_stock(p_org, p_order))
    union all
    (select * from app_order_held_stock(p_org, p_order)
     except select (k.key)::uuid, p_location, (k.value)::int from jsonb_each_text(p_checked) k)) then
    return;
  end if;
  if not app_is_privileged_context() and not app_can_location(p_org, p_location) then
    raise exception 'not assigned to this location' using errcode = 'SH004';
  end if;

  -- All balance rows first, product by product and "reserved" before "on_hand"
  -- as shipping takes them, so two at once never wait for each other. A product
  -- never held before gets its "reserved" row here, to have one to wait on.
  insert into stock_balances (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
  select gen_random_uuid(), p_org, (k.key)::uuid, p_location, 'reserved', 0, now() from jsonb_each_text(p_checked) k order by 3
  on conflict (variant_id, location_id, bucket) do nothing;
  perform 1 from stock_balances b
    where b.organization_id = p_org
      -- Not "incoming": nothing here counts it, and putting goods away takes it first.
      and b.bucket in ('on_hand', 'reserved', 'quarantined', 'damaged')
      and ((b.location_id = p_location and b.variant_id in (select (k.key)::uuid from jsonb_each_text(p_checked) k))
        or (b.variant_id, b.location_id) in (select h.variant_id, h.location_id from app_order_held_stock(p_org, p_order) h))
    order by b.variant_id, b.location_id, b.bucket::text desc for update;

  with freed as (
    update stock_reservations set status = 'released', released_at = now()
     where organization_id = p_org and order_id = p_order and status = 'active'
    returning id, variant_id, location_id, quantity
  ), moved as (
    insert into stock_movements (id, organization_id, variant_id, location_id, bucket, delta, reason, reference, actor_type, actor_id, created_at)
    select gen_random_uuid(), p_org, variant_id, location_id, 'reserved', -quantity, 'RESERVATION_RELEASED', id::text, p_actor_type, p_actor_id, now() from freed
  )
  insert into stock_balances (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
  select gen_random_uuid(), p_org, variant_id, location_id, 'reserved', -sum(quantity)::int, now()
    from freed group by variant_id, location_id order by variant_id, location_id
  on conflict (variant_id, location_id, bucket)
  do update set quantity = stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at;

  for n in select (k.key)::uuid as variant_id, (k.value)::int as quantity from jsonb_each_text(p_checked) k order by 1
  loop
    select coalesce(sum(case when bucket = 'on_hand' then quantity else -quantity end), 0)::int into v_free
      from stock_balances
     where organization_id = p_org and variant_id = n.variant_id and location_id = p_location
       and bucket in ('on_hand', 'reserved', 'quarantined', 'damaged');
    if v_free < n.quantity then
      raise exception 'not enough stock' using errcode = 'SH003', detail = greatest(v_free, 0) || '/' || n.quantity;
    end if;
    insert into stock_reservations (id, organization_id, variant_id, location_id, quantity, status, expires_at, created_at, order_id)
    values (gen_random_uuid(), p_org, n.variant_id, p_location, n.quantity, 'active', now() + make_interval(secs => p_ttl_seconds), now(), p_order)
    returning id into v_id;
    insert into stock_movements (id, organization_id, variant_id, location_id, bucket, delta, reason, reference, actor_type, actor_id, created_at)
    values (gen_random_uuid(), p_org, n.variant_id, p_location, 'reserved', n.quantity, 'RESERVATION_CREATED', v_id::text, p_actor_type, p_actor_id, now());
    insert into stock_balances (id, organization_id, variant_id, location_id, bucket, quantity, updated_at)
    values (gen_random_uuid(), p_org, n.variant_id, p_location, 'reserved', n.quantity, now())
    on conflict (variant_id, location_id, bucket)
    do update set quantity = stock_balances.quantity + excluded.quantity, updated_at = excluded.updated_at;
  end loop;
end $$;
revoke all on function app_hold_order_stock(uuid, uuid, uuid, jsonb, integer, text, uuid) from public, anon, authenticated;
grant execute on function app_hold_order_stock(uuid, uuid, uuid, jsonb, integer, text, uuid) to ops_app;

-- A store's item that SATURN did not know (deleted or re-coded there), and the
-- product a person said it is. Later orders that name it get that product.
create table if not exists shopify_product_matches (
  organization_id uuid not null references organizations(id) on delete cascade,
  -- What SATURN files the store's item under: its SKU, or a stand-in made from its title.
  shopify_sku text not null,
  -- Without a SKU, several sizes share that title: then which one it is, by the
  -- store's product id or the name of the size. Empty for an item with a SKU.
  store_item text not null default '',
  variant_id uuid not null references variants(id) on delete cascade,
  matched_by uuid,
  matched_at timestamptz not null default now(),
  primary key (organization_id, shopify_sku, store_item)
);
create index if not exists shopify_product_matches_variant_idx on shopify_product_matches (variant_id);
alter table shopify_product_matches enable row level security;
drop policy if exists shopify_product_matches_read on shopify_product_matches;
create policy shopify_product_matches_read on shopify_product_matches for select
  using (organization_id = any ((select app_any_perm_orgs(array['orders:read','products:read']))::uuid[]));
-- Written only by the server, for a person whose right was checked.
grant select, insert, update on shopify_product_matches to ops_app;

-- An edit on its way to the store remembers what the person replaced. If the
-- store shows something else by the time it is sent, somebody changed it there
-- too, and a person decides; before, the older edit silently won. Only a hash
-- of the address is kept. The first state counts while an edit is still open.
-- The governorate is its code when SATURN knows it, however it was written.
create or replace function app_address_hash(p_line1 text, p_line2 text, p_city text, p_governorate text)
returns text language sql immutable as $$
  select md5(string_agg(lower(btrim(regexp_replace(coalesce(v, ''), '[ \t\n\r\f\v\u00A0]+', ' ', 'g'))), '|' order by n))
    from unnest(array[p_line1, p_line2, p_city, p_governorate]) with ordinality as x(v, n)
$$;

create or replace function trg_queue_order_address()
returns trigger language plpgsql security definer set search_path = public as $$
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
    perform queue_shopify_write(new.organization_id, 'order_address', v_order,
      case when tg_op = 'UPDATE'
           then jsonb_build_object('before', app_address_hash(old.line1, old.line2, old.city, coalesce(old.governorate_code, old.raw_governorate)))
           else '{}'::jsonb end,
      app_session_user());
  end if;
  return new;
end $$;

create or replace function trg_queue_order_lines()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_row order_lines;
begin
  v_row := coalesce(new, old);
  if app_session_user() is not null
     and exists (select 1 from shopify_order_imports i
                  where i.organization_id = v_row.organization_id and i.order_id = v_row.order_id
                    and i.status = 'imported') then
    perform queue_shopify_write(v_row.organization_id, 'order_lines', v_row.order_id, '{}'::jsonb, app_session_user());
    if tg_op = 'DELETE' then
      -- created_at = now(): this very edit opened the record, so these are the items it replaces.
      update shopify_pending_writes
         set detail = jsonb_set(detail, '{before}', coalesce(detail -> 'before', '[]'::jsonb)
                        || jsonb_build_object('variant_id', old.variant_id, 'quantity', old.quantity))
       where organization_id = v_row.organization_id and kind = 'order_lines' and entity_id = v_row.order_id
         and done_at is null and created_at = now();
    end if;
  end if;
  return null;
end $$;

-- The order page asks for the tickets of one order.
create index if not exists tickets_tenant_order_idx on tickets (organization_id, order_id) where order_id is not null;
