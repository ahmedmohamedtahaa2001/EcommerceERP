-- =============================================================================
-- Orders received from connected store channels (Salla, EasyOrders, …).
-- One row per external order: imported orders link to the ERP order; failed
-- ones keep the payload and the reason so they can be fixed and retried.
-- A channel resending the same order never creates a second ERP order.
-- =============================================================================
create table channel_order_imports (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  connection_id   uuid references provider_connections(id) on delete set null,
  provider        text not null,
  external_id     text not null,
  external_number text,
  status          text not null default 'pending' check (status in ('pending', 'imported', 'failed')),
  order_id        uuid references orders(id) on delete set null,
  error_code      text,
  error_detail    text,
  payload         jsonb not null,
  attempts        integer not null default 1,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, provider, external_id)
);
create index channel_order_imports_recent_idx on channel_order_imports (organization_id, created_at desc);

alter table channel_order_imports enable row level security;
create policy channel_order_imports_read on channel_order_imports for select
  using (app_has_perm(organization_id, 'orders:read'));
create policy channel_order_imports_write on channel_order_imports for insert
  with check (app_has_perm(organization_id, 'orders:create'));
create policy channel_order_imports_update on channel_order_imports for update
  using (app_has_perm(organization_id, 'orders:create'))
  with check (app_has_perm(organization_id, 'orders:create'));

revoke all on channel_order_imports from public, anon, authenticated;
grant select, insert, update on channel_order_imports to ops_app;
