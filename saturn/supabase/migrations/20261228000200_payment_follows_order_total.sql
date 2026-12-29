-- The amount to collect follows the order's total.
--
-- A payment was saved as the sum of the order's items, without its discount
-- and shipping, and stayed there when the total changed later (items edited,
-- money refreshed from Shopify). The first save is fixed in the app; this
-- trigger keeps an uncollected payment equal to the total afterwards, whoever
-- changes it: people who edit orders may not write payments themselves.
-- A collected, failed or returned payment is a fact and is never touched, nor
-- is an order with several payments (which one changes is not known).
set local lock_timeout = '5s';

create or replace function trg_payment_follows_total() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments p
     set amount_minor = new.total_minor, updated_at = now()
   where p.organization_id = new.organization_id and p.order_id = new.id
     and p.status in ('pending', 'pending_collection')
     and p.amount_minor is distinct from new.total_minor
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id);
  return null;
end $$;

revoke all on function trg_payment_follows_total() from public, anon, authenticated;

drop trigger if exists trg_payment_follows_total on orders;
create trigger trg_payment_follows_total
  after update of total_minor on orders
  for each row when (new.total_minor is distinct from old.total_minor)
  execute function trg_payment_follows_total();
