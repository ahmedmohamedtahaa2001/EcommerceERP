-- SATURN's own timetable, and what sending by itself needs.
--   job_schedules, job_runs   when each background job is due, and how every run ended
--   marketing_opt_outs   numbers that asked for no more offers
--   marketing_sends      offers sent to a number, for the limit per customer
--   cart_recovery_sends  every reminder about an abandoned cart, and what became of it
--   team_outbox          alerts and approval requests on their way to the team's Telegram
-- Nothing new is switched on by this. Additive.
-- Going back: put the old program back first. Then drop these tables, the
-- function marketing_refused and the columns and constraints added below.

set local lock_timeout = '5s';

create table job_schedules (
  key text primary key,
  every_seconds integer not null check (every_seconds > 0),
  next_due_at timestamptz not null default now(),
  -- The run that has it now, and the last sign of life of whoever runs it.
  running_run uuid,
  heartbeat_at timestamptz,
  last_started_at timestamptz,
  last_success_at timestamptz,
  last_failed_at timestamptz,
  last_error text,
  -- Failures since the last success. It is tried later each time, up to a limit.
  failures integer not null default 0,
  switched_off boolean not null default false,
  updated_at timestamptz not null default now()
);
create table job_runs (
  id uuid primary key default gen_random_uuid(),
  key text not null references job_schedules(key) on delete cascade,
  status text not null check (status in ('running', 'completed', 'failed', 'cancelled')),
  -- When it should have begun, and how many turns were passed over before it.
  due_at timestamptz not null,
  missed integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb not null default '{}'::jsonb,
  -- Businesses whose part failed while the others went on: [{ "tenantId", "error" }].
  problems jsonb not null default '[]'::jsonb,
  error text
);
create index if not exists job_runs_recent_idx on job_runs (key, started_at desc);
create index if not exists job_runs_age_idx on job_runs (started_at);

create table marketing_opt_outs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  phone text not null,
  source text not null,
  -- The message it was asked in: Meta may deliver one twice.
  message_id text,
  created_at timestamptz not null default now(),
  unique (organization_id, message_id)
);
create index if not exists marketing_opt_outs_phone_idx on marketing_opt_outs (organization_id, phone, created_at desc);

create table marketing_sends (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  phone text not null,
  source text not null,
  sent_at timestamptz not null default now()
);
create index if not exists marketing_sends_phone_idx on marketing_sends (organization_id, phone, sent_at desc);

-- The latest word counts, whether it came by message or was written down for
-- any customer who has this number.
create or replace function marketing_refused(org uuid, number text) returns boolean
language sql stable set search_path = public as $$
  select coalesce((
    select w.granted from (
      select false as granted, m.created_at as at from marketing_opt_outs m where m.organization_id = org and m.phone = number
      union all
      select k.granted, k.granted_at from consents k
       where k.organization_id = org and k.channel = 'whatsapp' and k.purpose = 'marketing'
         and k.customer_id in (select c.id from customers c where c.organization_id = org and c.phone = number
                               union select cp.customer_id from customer_phones cp where cp.organization_id = org and cp.phone = number)
    ) w order by w.at desc, w.granted limit 1), true) = false
$$;

-- Abandoned carts. "uncertain": nobody knows whether the last reminder
-- arrived, so a person decides before anything more is sent.
alter table cart_recoveries drop constraint if exists cart_recoveries_status_check;
alter table cart_recoveries add constraint cart_recoveries_status_check
  check (status in ('pending', 'sent', 'recovered', 'skipped', 'expired', 'uncertain'));
alter table cart_recoveries add column if not exists tries integer not null default 0;
alter table cart_recoveries add column if not exists next_try_at timestamptz;
-- What Shopify says about the customer's marketing consent: true, false, or null when it says nothing.
alter table cart_recoveries add column if not exists shopify_consent boolean;
create table cart_recovery_sends (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  cart_id uuid not null references cart_recoveries(id) on delete cascade,
  -- The first, second or third reminder.
  nth integer not null,
  status text not null default 'sending' check (status in ('sending', 'accepted', 'failed', 'uncertain', 'arrived', 'closed')),
  channel text,
  provider_message_id text,
  error_code text,
  detail text,
  created_at timestamptz not null default now(),
  settled_by uuid references users(id) on delete set null,
  settled_at timestamptz
);
create index if not exists cart_recovery_sends_cart_idx on cart_recovery_sends (cart_id, created_at);
create index if not exists cart_recovery_sends_message_idx on cart_recovery_sends (organization_id, provider_message_id) where provider_message_id is not null;

create table team_outbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  kind text not null check (kind in ('alert', 'approval')),
  source_id uuid not null,
  body text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'accepted', 'failed', 'uncertain', 'skipped')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  error_code text,
  detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, kind, source_id)
);
create index if not exists team_outbox_due_idx on team_outbox (organization_id, next_attempt_at) where status in ('queued', 'sending');

-- Order news sent through POST /v1/notifications: known like the others.
alter table notifications add column if not exists status text not null default 'sent' check (status in ('sending', 'sent', 'uncertain'));
alter table notifications add column if not exists provider_message_id text;
alter table notifications add column if not exists updated_at timestamptz not null default now();
alter table event_messages drop constraint if exists event_messages_sender_check;
alter table event_messages add constraint event_messages_sender_check check (sender in ('flow', 'recipe', 'notice'));

-- Taken just before the confirmation question goes out: two clicks, or a click and
-- the timer, send one.
alter table cod_tasks add column if not exists sending_at timestamptz;

-- A run always names a version that exists.
alter table flow_runs add constraint flow_runs_version_fk foreign key (flow_id, version) references flow_versions (flow_id, version);

do $$
declare t text;
begin
  foreach t in array array['job_schedules', 'job_runs', 'marketing_opt_outs', 'marketing_sends', 'cart_recovery_sends', 'team_outbox'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
  end loop;
end $$;
-- Whoever reads orders may see that reminders failed. Written by the server only.
create policy cart_recovery_sends_read on cart_recovery_sends for select using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
grant select on cart_recovery_sends to ops_app;
revoke all on function marketing_refused(uuid, text) from public, anon, authenticated;
