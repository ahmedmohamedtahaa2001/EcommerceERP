-- What SATURN wants Shopify to send, and what it found at the last look.
-- Shopify removes a subscription by itself after repeated failed deliveries,
-- and says so to nobody. One row per linked store. Additive.
-- Going back: put the old program back first, then drop this table.

set local lock_timeout = '5s';

create table shopify_webhook_watch (
  organization_id uuid primary key references organizations(id) on delete cascade,
  shop_domain text not null,
  -- The address SATURN gave Shopify when the link was saved, or found there.
  base_url text not null check (base_url like 'https://%'),
  -- Instant updates were switched on for this store.
  wants_changes boolean not null default false,
  checked_at timestamptz,
  -- Null: never looked at. The two lists hold Shopify's topic names.
  missing text[],
  restored text[] not null default '{}',
  restored_at timestamptz,
  -- Since when nothing was missing, look after look. Orders placed before it can't count as missed.
  whole_since timestamptz,
  -- The version Shopify writes the deliveries in; set in the app's settings at Shopify.
  api_version text,
  failures integer not null default 0,
  last_error text,
  updated_at timestamptz not null default now()
);

alter table shopify_webhook_watch enable row level security;
create policy shopify_webhook_watch_read on shopify_webhook_watch for select
  using (organization_id = any ((select app_perm_orgs('settings:manage'))::uuid[]));
revoke all on shopify_webhook_watch from public, anon, authenticated;
grant select on shopify_webhook_watch to ops_app;
