-- WhatsApp through more than one provider. docs/architecture/whatsapp-messaging.md.
--
-- Safe while the program from before still runs: it knows nothing of the new
-- columns and tables, and every new column may be empty.
--
-- Going back: docs/releases/rollback/20270113000100_whatsapp_providers.sql says how, in
-- which order, and what is lost. Connect WhatsApp only when no server with the
-- program from before runs any more: it would throw stored WhatsApp webhooks away.

set local lock_timeout = '5s';

-- How a connection stands at its provider, looked at every few minutes.
alter table provider_connections
  add column if not exists live_state text check (live_state in ('ready', 'limited', 'connecting', 'needs_login', 'stopped', 'blocked', 'misconfigured', 'unreachable')),
  add column if not exists live_problems text[] not null default '{}',
  add column if not exists live_detail text check (char_length(live_detail) <= 300),
  add column if not exists live_identity text check (char_length(live_identity) <= 200),
  add column if not exists live_facts jsonb not null default '{}'::jsonb,
  add column if not exists live_checked_at timestamptz,
  -- Since when it can, or can't, send.
  add column if not exists live_since timestamptz,
  -- Up to here we know we missed nothing (only for a provider whose webhooks can get lost).
  add column if not exists caught_up_to timestamptz;

-- Who carried a message. Empty: from before, or a report that overtook our own row.
alter table message_deliveries add column if not exists provider text;

alter table integration_inbox drop constraint if exists integration_inbox_provider_check;
alter table integration_inbox add constraint integration_inbox_provider_check check (provider in ('shopify', 'bosta', 'whatsapp'));

-- A question whose buttons went out as numbered lines: what each number stands for.
create table message_choices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  phone text not null check (phone ~ '^\+[0-9]{6,15}$'),
  choices jsonb not null,
  provider_message_id text check (char_length(provider_message_id) <= 300),
  asked_at timestamptz not null default now(),
  -- The customer's message that answered it. Read again, it gives the same answer.
  answered_by text check (char_length(answered_by) <= 300)
);
create index message_choices_phone_idx on message_choices (organization_id, phone, asked_at desc);
create index message_choices_age_idx on message_choices (asked_at);
alter table message_choices enable row level security;
revoke all on message_choices from public, anon, authenticated, ops_app;

-- Messages waiting to be sent, for modules without a queue of their own.
-- One row per message and key, carried out by the job "message-outbox".
create table message_outbox (
  -- Also the message's name at the provider: the same id is the same message.
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  -- Which module asked, e.g. "orders".
  source text not null check (source ~ '^[a-z][a-z0-9_.-]{1,59}$'),
  -- The module's own name for it, e.g. "shipped:<order id>". Asked again, nothing more is sent.
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  order_id uuid references orders(id) on delete set null,
  recipient text check (recipient ~ '^\+[0-9]{6,15}$'),
  -- What was asked for, as OrgMessenger takes it. Emptied by the cleaning rules.
  message jsonb not null,
  status text not null default 'queued' check (status in ('queued', 'sending', 'accepted', 'failed', 'uncertain', 'expired', 'withdrawn')),
  attempts integer not null default 0,
  next_attempt_at timestamptz default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz,
  -- The first try nobody knows the end of.
  uncertain_since timestamptz,
  -- Exactly which connection tried it (a fingerprint, no secret): an unclear send is repeated nowhere else.
  sender text,
  provider text,
  channel text check (channel in ('whatsapp', 'sms')),
  provider_message_id text check (char_length(provider_message_id) <= 300),
  error_code text check (char_length(error_code) <= 60),
  error_detail text check (char_length(error_detail) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, dedupe_key)
);
create index message_outbox_due_idx on message_outbox (organization_id, next_attempt_at) where next_attempt_at is not null;
create index message_outbox_sending_idx on message_outbox (claimed_at) where status = 'sending';
create index message_outbox_recent_idx on message_outbox (organization_id, updated_at desc);
alter table message_outbox enable row level security;
revoke all on message_outbox from public, anon, authenticated, ops_app;
-- The words and the number are the customer's: nobody reads them here.
grant select (id, organization_id, source, dedupe_key, order_id, status, attempts, next_attempt_at, expires_at, uncertain_since, provider, channel, provider_message_id, error_code, error_detail, created_at, updated_at)
  on message_outbox to ops_app;
create policy message_outbox_read on message_outbox for select
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));

-- Puts a message in the queue, in the transaction of the change it tells about.
-- Callable for whoever makes that change; the program decides who may.
create or replace function message_enqueue(p_org uuid, p_source text, p_key text, p_recipient text, p_message jsonb, p_order uuid, p_not_before timestamptz, p_expires timestamptz)
returns table (id uuid, duplicate boolean)
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if app_session_user() is not null and not app_is_member(p_org) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  if p_order is not null and not exists (select 1 from orders o where o.id = p_order and o.organization_id = p_org) then raise exception 'unknown order' using errcode = '23503'; end if;
  insert into message_outbox as m (organization_id, source, dedupe_key, recipient, message, order_id, next_attempt_at, expires_at)
    values (p_org, p_source, p_key, p_recipient, p_message, p_order, coalesce(p_not_before, now()), p_expires)
    on conflict (organization_id, dedupe_key) do nothing returning m.id into v_id;
  if v_id is not null then return query select v_id, false; return; end if;
  return query select m.id, true from message_outbox m where m.organization_id = p_org and m.dedupe_key = p_key;
end $$;
revoke all on function message_enqueue(uuid, text, text, text, jsonb, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function message_enqueue(uuid, text, text, text, jsonb, uuid, timestamptz, timestamptz) to ops_app;

-- No longer true: it is not sent, if nobody has begun to. Returns whether it was stopped.
create or replace function message_withdraw(p_org uuid, p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if app_session_user() is not null and not app_is_member(p_org) then raise exception 'not a member of this business' using errcode = '42501'; end if;
  update message_outbox set status = 'withdrawn', next_attempt_at = null, updated_at = now()
   where organization_id = p_org and dedupe_key = p_key and status = 'queued';
  return found;
end $$;
revoke all on function message_withdraw(uuid, text) from public, anon, authenticated;
grant execute on function message_withdraw(uuid, text) to ops_app;
