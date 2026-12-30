-- Automatic messages that retry and say what really happened (G25).
-- recipe_runs becomes the queue: a run is claimed before it is sent, tried
-- again only when the provider clearly did not take it, and given up after a
-- limit. message_deliveries keeps what the provider reported about a message
-- it took. "Accepted" is not "delivered". Additive; old rows keep their words
-- ('sent' then meant accepted by the provider).
-- Going back: drop message_deliveries and the new columns, and put the old
-- status check back after changing the new words.
-- Design: madar-rea/modules/automations/saturn-design.md

set local lock_timeout = '5s';

create table if not exists message_deliveries (
  organization_id uuid not null references organizations(id) on delete cascade,
  channel text not null check (channel in ('whatsapp', 'sms')),
  provider_message_id text not null,
  status text not null default 'accepted' check (status in ('accepted', 'sent', 'failed', 'delivered', 'read')),
  error_code text,
  error_detail text,
  accepted_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, channel, provider_message_id)
);
alter table message_deliveries enable row level security;
drop policy if exists message_deliveries_read on message_deliveries;
create policy message_deliveries_read on message_deliveries for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
-- Written only by the server: when a provider takes a message, and by its signed webhook.
revoke all on message_deliveries from public, anon, authenticated, ops_app;
grant select on message_deliveries to ops_app;

alter table recipe_runs
  add column if not exists body text,
  add column if not exists error_code text,
  add column if not exists attempts integer not null default 0,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists claimed_at timestamptz,
  add column if not exists expires_at timestamptz,
  add column if not exists provider_message_id text,
  add column if not exists updated_at timestamptz not null default now();
alter table recipe_runs drop constraint if exists recipe_runs_status_check;
alter table recipe_runs add constraint recipe_runs_status_check
  check (status in ('sent', 'simulated', 'skipped', 'failed', 'queued', 'sending', 'accepted', 'uncertain', 'not_connected'));
create index if not exists recipe_runs_waiting_idx on recipe_runs (organization_id, next_attempt_at)
  where status in ('queued', 'sending', 'not_connected');

-- The COD confirmation request: the same rules, on the task it belongs to.
alter table cod_tasks
  add column if not exists send_failures integer not null default 0,
  add column if not exists next_send_at timestamptz,
  add column if not exists last_message_id text,
  add column if not exists last_send_error text;
