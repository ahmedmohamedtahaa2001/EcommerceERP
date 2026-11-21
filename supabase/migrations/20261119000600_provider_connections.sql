-- =============================================================================
-- Provider connections: the credentials vault.
--
-- One row per connected provider account (WhatsApp, SMS, SMTP, payments,
-- marketplaces, AI, custom HTTP APIs). `config` holds the non-secret settings
-- (phone number id, host, from address…). `secrets_enc` holds the secret
-- values (tokens, passwords, keys) encrypted by the application with
-- AES-256-GCM under OPERIX_SECRETS_KEY; the database never sees them in
-- clear, so a database dump or a leaked backup doesn't leak credentials.
-- `secret_hints` keeps the last 4 characters of each secret for display.
--
-- Only holders of settings:manage (the owner) can read or change rows.
-- Inbound webhooks look a connection up by id through a security-definer
-- function, so they work without a signed-in user.
-- =============================================================================

create table provider_connections (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  provider        text not null check (provider ~ '^[a-z][a-z0-9_]{1,39}$'),
  label           text not null default 'default' check (length(label) between 1 and 80),
  config          jsonb not null default '{}'::jsonb,
  secrets_enc     text,
  secret_hints    jsonb not null default '{}'::jsonb,
  active          boolean not null default true,
  status          text not null default 'untested'
                    check (status in ('untested', 'ok', 'failed', 'saved')),
  last_tested_at  timestamptz,
  last_error      text,
  created_by      uuid references users(id) on delete set null,
  updated_by      uuid references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, provider, label)
);
create index provider_connections_active_idx
  on provider_connections (organization_id, provider) where active;

alter table provider_connections enable row level security;

create policy provider_connections_read on provider_connections for select
  using (app_has_perm(organization_id, 'settings:manage'));
create policy provider_connections_insert on provider_connections for insert
  with check (app_has_perm(organization_id, 'settings:manage'));
create policy provider_connections_update on provider_connections for update
  using (app_has_perm(organization_id, 'settings:manage'))
  with check (app_has_perm(organization_id, 'settings:manage'));
create policy provider_connections_delete on provider_connections for delete
  using (app_has_perm(organization_id, 'settings:manage'));

revoke all on provider_connections from public, anon, authenticated;
grant select, insert, update, delete on provider_connections to ops_app;

-- A connection as an inbound webhook sees it (no signed-in user): which
-- business it belongs to, and the encrypted secrets to verify the signature.
create or replace function provider_connection_for_webhook(p_id uuid)
returns table (organization_id uuid, provider text, config jsonb, secrets_enc text, active boolean)
language sql stable security definer
set search_path = public
as $$
  select organization_id, provider, config, secrets_enc, active
    from provider_connections where id = p_id
$$;
revoke all on function provider_connection_for_webhook(uuid) from public, anon, authenticated;
grant execute on function provider_connection_for_webhook(uuid) to ops_app;

-- Sending a message on the business's behalf (e.g. a sales agent sending a
-- COD confirmation) needs the active connection's credentials even though
-- that user can't read the vault. Callable only by members of the business.
create or replace function provider_connection_for_use(p_org uuid, p_provider text)
returns table (id uuid, config jsonb, secrets_enc text)
language sql stable security definer
set search_path = public
as $$
  select id, config, secrets_enc
    from provider_connections
   where organization_id = p_org and provider = p_provider and active
     and (auth.uid() is null or app_is_member(p_org))
   order by updated_at desc
   limit 1
$$;
revoke all on function provider_connection_for_use(uuid, text) from public, anon, authenticated;
grant execute on function provider_connection_for_use(uuid, text) to ops_app;

-- Which channel the last confirmation request actually went out on
-- (whatsapp, sms, or simulated when nothing is connected).
alter table cod_tasks add column last_channel text
  check (last_channel in ('whatsapp', 'sms', 'simulated'));
