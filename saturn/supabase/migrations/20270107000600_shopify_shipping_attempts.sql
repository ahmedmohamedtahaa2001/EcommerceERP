-- Shipping told to Shopify whose outcome is not written down yet. Shopify
-- lowers its stock when it takes one; SATURN has to know, or it would take the
-- same pieces off a second time. A row is there only between asking and knowing.
set local lock_timeout = '5s';

create table if not exists shopify_shipping_attempts (
  organization_id uuid not null references organizations(id) on delete cascade,
  order_id uuid not null references orders(id) on delete cascade,
  location_gid text not null,
  fulfillment_order_ids text[] not null,
  -- Shopify's variant id to pieces.
  units jsonb not null,
  asked_at timestamptz not null default now(),
  primary key (organization_id, order_id, location_gid)
);
comment on table shopify_shipping_attempts is 'Server only: shipments told to Shopify whose answer has not arrived.';
-- No policy: only the server's own work reads and writes it.
alter table shopify_shipping_attempts enable row level security;
revoke all on shopify_shipping_attempts from public, anon, authenticated;
