-- The call queue: who calls a customer, when to call again, how each call
-- ended, and why an order was cancelled. Extends cod_tasks; additive, so the
-- app version before it keeps working.
-- Design: docs/product/saturn-v2/CALL_QUEUE.md

set local lock_timeout = '5s';

alter table cod_tasks
  add column if not exists assigned_at     timestamptz,
  -- Not to be called before this time. Null: any time.
  add column if not exists next_attempt_at timestamptz,
  -- Calls nobody answered since the customer was last reached.
  add column if not exists unanswered      integer not null default 0,
  add column if not exists last_result     text;
create index if not exists cod_tasks_open_queue_idx
  on cod_tasks (organization_id, assigned_to, next_attempt_at)
  where status in ('pending', 'needs_agent');

alter table cod_attempts
  add column if not exists next_attempt_at timestamptz,
  -- Chosen by the screen for one press of a button: a repeat saves nothing.
  add column if not exists request_id      uuid;
create unique index if not exists cod_attempts_request_key
  on cod_attempts (organization_id, request_id) where request_id is not null;

-- Why it was cancelled, as a short code to count. Empty for older orders and
-- whenever nobody said: it is never guessed.
alter table orders add column if not exists cancel_reason text;

-- The question ends when the order is decided anywhere: the order page, bulk
-- confirm, Shopify, a merge, a parcel. Otherwise the customer is asked about
-- an order that is already on its way. A trigger, because the person moving
-- the order may have no right to these rows.
create or replace function trg_close_confirmation_tasks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update cod_tasks
     set status = 'resolved', outcome = 'closed_elsewhere', resolved_at = now(), next_attempt_at = null
   where organization_id = new.organization_id and order_id = new.id and status in ('pending', 'needs_agent');
  return null;
end $$;
revoke all on function trg_close_confirmation_tasks() from public, anon, authenticated;
create or replace trigger close_confirmation_tasks after update of status on orders
  for each row when (old.status is distinct from new.status and new.status not in ('pending', 'on_hold', 'validated'))
  execute function trg_close_confirmation_tasks();

-- Questions left open about orders that were decided before this.
update cod_tasks t
   set status = 'resolved', outcome = 'closed_elsewhere', resolved_at = now()
  from orders o
 where o.organization_id = t.organization_id and o.id = t.order_id
   and t.status in ('pending', 'needs_agent') and o.status not in ('pending', 'on_hold', 'validated');

-- Someone who leaves, or whose new role may not change orders, keeps no
-- customers: theirs go back to everyone.
create or replace function trg_release_confirmation_tasks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.active and exists (
       select 1 from roles r join role_permissions p on p.organization_id = r.organization_id and p.role_id = r.id
        where r.organization_id = new.organization_id and r.name = new.role and p.permission_key = 'orders:update') then
    return null;
  end if;
  update cod_tasks set assigned_to = null, assigned_at = null
   where organization_id = old.organization_id and assigned_to = old.user_id and status in ('pending', 'needs_agent');
  return null;
end $$;
revoke all on function trg_release_confirmation_tasks() from public, anon, authenticated;
create or replace trigger release_confirmation_tasks_left after delete on memberships
  for each row execute function trg_release_confirmation_tasks();
create or replace trigger release_confirmation_tasks_off after update of active, role on memberships
  for each row when (old.active is distinct from new.active or old.role is distinct from new.role) execute function trg_release_confirmation_tasks();

-- The call history is a record of people's work: added to, never changed.
-- Deleting its task would erase it too.
revoke update, delete on cod_attempts from ops_app;
revoke delete on cod_tasks from ops_app;
