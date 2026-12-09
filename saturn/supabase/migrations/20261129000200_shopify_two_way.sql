-- =============================================================================
-- Two-way Shopify sync state.
--
-- shopify_order_imports gains the Shopify side of each order: what Shopify
-- last said (pulled) and what SATURN last sent (pushed), so status moves both
-- ways without echoing a change back to where it came from.
--
-- shopify_stock_state holds, per variant and Shopify-linked location, the last
-- quantity both sides agreed on. The stock sync three-way merges against it:
-- merged = agreed + (Shopify − agreed) + (SATURN − agreed), so a change made on
-- either side survives and neither side overwrites the other.
--
-- shopify_customer_links ties a SATURN customer to its Shopify customer, with a
-- fingerprint of the last synced fields to detect which side changed.
-- All three are written by the API's service context; members read them.
-- =============================================================================

alter table shopify_order_imports
  add column shopify_status   text check (shopify_status in ('open', 'fulfilled', 'delivered', 'cancelled')),
  add column refunded_minor   bigint not null default 0,
  add column tracking_number  text,
  add column tracking_company text,
  add column pulled_at        timestamptz,
  add column pushed_status    text check (pushed_status in ('fulfilled', 'delivered', 'cancelled')),
  add column pushed_at        timestamptz,
  add column push_error       text;

create index shopify_order_imports_order_idx
  on shopify_order_imports (organization_id, order_id) where order_id is not null;

alter table shopify_connections
  add column orders_pulled_at timestamptz;

create table shopify_stock_state (
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null references variants(id) on delete cascade,
  location_id     uuid not null references locations(id) on delete cascade,
  last_quantity   integer not null,
  synced_at       timestamptz not null default now(),
  primary key (organization_id, variant_id, location_id)
);

alter table shopify_stock_state enable row level security;
create policy shopify_stock_state_read on shopify_stock_state for select
  using (app_has_perm(organization_id, 'inventory:read'));
revoke all on shopify_stock_state from public, anon, authenticated;
grant select on shopify_stock_state to ops_app;

create table shopify_customer_links (
  organization_id     uuid not null references organizations(id) on delete cascade,
  customer_id         uuid not null references customers(id) on delete cascade,
  shopify_customer_id text not null,
  synced_hash         text,
  synced_at           timestamptz not null default now(),
  primary key (organization_id, customer_id),
  unique (organization_id, shopify_customer_id)
);

alter table shopify_customer_links enable row level security;
create policy shopify_customer_links_read on shopify_customer_links for select
  using (app_has_perm(organization_id, 'customers:read'));
revoke all on shopify_customer_links from public, anon, authenticated;
grant select on shopify_customer_links to ops_app;
