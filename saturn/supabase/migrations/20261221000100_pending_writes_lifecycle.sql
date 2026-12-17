-- SATURN -> Shopify edits get a visible lifecycle.
--
-- Before: an edit was "open" (done_at null) or "done"; after 5 failed tries it
-- silently left the send queue and nothing showed it. Now every row has a
-- status a person can see and act on:
--   pending    waiting to be sent (or waiting for its next try)
--   succeeded  Shopify accepted it
--   skipped    nothing to send (not in Shopify, or already the same there)
--   failed     gave up after the attempt limit; stays open until a person
--              retries it or a new edit of the same record revives it
-- Retries wait longer each time (next_attempt_at), instead of every sync.
-- Additive only: done_at keeps its meaning ("closed"), so old code still works.

alter table shopify_pending_writes
  add column if not exists status text not null default 'pending',
  add column if not exists next_attempt_at timestamptz,
  add column if not exists last_attempt_at timestamptz;

alter table shopify_pending_writes drop constraint if exists shopify_pending_writes_status_check;
alter table shopify_pending_writes
  add constraint shopify_pending_writes_status_check
  check (status in ('pending', 'succeeded', 'skipped', 'failed'));

-- Existing rows, read from what the old columns meant.
update shopify_pending_writes set status = case
    when done_at is not null and last_error is null then 'succeeded'
    when done_at is not null then 'skipped'
    when attempts >= 5 then 'failed'
    else 'pending'
  end
 where status = 'pending';

-- The sender reads due rows; the health screen counts by status.
create index if not exists shopify_pending_writes_due_idx
  on shopify_pending_writes (organization_id, next_attempt_at, created_at)
  where done_at is null and status = 'pending';
create index if not exists shopify_pending_writes_status_idx
  on shopify_pending_writes (organization_id, status, created_at desc);

-- A new edit of a record whose last send failed brings that row back to life
-- (the sender always re-reads the current value), instead of being dropped by
-- the one-open-row rule.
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
    do update set status = 'pending', attempts = 0, next_attempt_at = null,
                  requested_by = excluded.requested_by
          where shopify_pending_writes.status = 'failed';
  end if;
end $$;

-- People who manage integrations may send a failed edit again.
drop policy if exists shopify_pending_writes_retry on shopify_pending_writes;
create policy shopify_pending_writes_retry on shopify_pending_writes for update
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
grant update (status, attempts, next_attempt_at, done_at, last_error, last_attempt_at) on shopify_pending_writes to ops_app;
