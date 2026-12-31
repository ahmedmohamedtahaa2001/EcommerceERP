-- One record (a customer, a cost, a stock line, a product) that a sync could
-- not bring over, and what became of it. Only failures are written: a record
-- in step costs nothing. Closed when it goes through, or when its source no
-- longer has it. Orders, edits, webhooks and parcels keep their own tables.
-- Going back: put the old program back first, then drop this table.

set local lock_timeout = '5s';

create table sync_item_problems (
  organization_id uuid not null references organizations(id) on delete cascade,
  provider text not null check (provider in ('shopify', 'bosta')),
  entity text not null check (entity in ('customer', 'cost', 'stock', 'product')),
  -- The provider's own id; for stock "<item>@<location>".
  external_id text not null check (char_length(external_id) between 1 and 300),
  operation text not null check (operation in ('pull', 'push')),
  internal_id uuid,
  -- temporary: may pass by itself. data: the same until somebody changes the record.
  -- unclear: it may have reached the provider.
  kind text not null check (kind in ('temporary', 'data', 'unclear')),
  error text not null,
  -- Tries since it last went wrong for the first time.
  attempts integer not null default 1,
  first_failed_at timestamptz not null default now(),
  last_attempt_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_as text check (closed_as in ('succeeded', 'gone')),
  primary key (organization_id, provider, entity, operation, external_id),
  check ((closed_at is null) = (closed_as is null))
);
create index sync_item_problems_open_idx on sync_item_problems (organization_id, last_attempt_at desc) where closed_at is null;
create index sync_item_problems_closed_idx on sync_item_problems (closed_at) where closed_at is not null;

alter table sync_item_problems enable row level security;
create policy sync_item_problems_read on sync_item_problems for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
revoke all on sync_item_problems from public, anon, authenticated;
grant select on sync_item_problems to ops_app;
