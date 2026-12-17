-- Durable inbox for provider webhooks (Shopify, Bosta).
--
-- Before: a webhook was processed inside the HTTP request (an order import
-- could take seconds; Shopify allows 5 s), with no record of the delivery and
-- no de-duplication by delivery id. Now the route checks the signature,
-- stores the delivery here once, answers 200, and a background worker
-- processes it with retries. A delivery Shopify (or Bosta) sends again is
-- recognised by its id and stored only once.
--
--   received    stored, waiting for the worker
--   processing  claimed by a worker (a crash leaves it; it is reclaimed)
--   processed   done
--   failed      the last try failed; tried again at next_attempt_at
--   dead        gave up after the attempt limit; a person can retry it
--
-- delivery_id: Shopify's X-Shopify-Webhook-Id (the same on every retry of one
-- delivery); Bosta sends no id, so SATURN derives one from tracking number,
-- state and timestamp. Payloads are kept 30 days after processing (pruned by
-- the worker) for debugging and replays; they hold customer data, so only
-- people who manage integrations can read them.

create table if not exists integration_inbox (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references organizations(id) on delete cascade,
  provider             text not null check (provider in ('shopify', 'bosta')),
  topic                text not null,
  delivery_id          text not null,
  event_id             text,
  external_resource_id text,
  payload              jsonb not null,
  received_at          timestamptz not null default now(),
  status               text not null default 'received'
                         check (status in ('received', 'processing', 'processed', 'failed', 'dead')),
  attempts             integer not null default 0,
  next_attempt_at      timestamptz not null default now(),
  claimed_at           timestamptz,
  processed_at         timestamptz,
  last_error           text,
  constraint integration_inbox_delivery_uq unique (organization_id, provider, delivery_id)
);

-- The worker's queue (all businesses), and the health screen per business.
create index if not exists integration_inbox_due_idx
  on integration_inbox (next_attempt_at)
  where status in ('received', 'failed');
create index if not exists integration_inbox_org_idx
  on integration_inbox (organization_id, received_at desc);
create index if not exists integration_inbox_org_status_idx
  on integration_inbox (organization_id, status)
  where status in ('received', 'processing', 'failed', 'dead');

alter table integration_inbox enable row level security;
drop policy if exists integration_inbox_read on integration_inbox;
create policy integration_inbox_read on integration_inbox for select
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
drop policy if exists integration_inbox_retry on integration_inbox;
create policy integration_inbox_retry on integration_inbox for update
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
revoke all on integration_inbox from public, anon, authenticated;
grant select on integration_inbox to ops_app;
grant update (status, attempts, next_attempt_at, last_error) on integration_inbox to ops_app;
