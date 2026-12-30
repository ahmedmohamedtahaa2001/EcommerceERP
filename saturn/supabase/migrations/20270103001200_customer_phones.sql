-- More than one phone per customer (G32). customers.phone stays the main
-- number: Shopify, orders and messages use it. This table holds only the
-- others, so no number has two homes. Additive.
-- Going back: drop customer_phones after exporting it.

set local lock_timeout = '5s';

create table if not exists customer_phones (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  phone text not null check (phone ~ '^\+[0-9]{8,15}$'),
  label text check (char_length(btrim(label)) between 1 and 60),
  -- How it came here: typed by a person, kept from a merged customer, or the main number before another took its place.
  source text not null default 'person' check (source in ('person', 'merge', 'was_main')),
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists customer_phones_once on customer_phones (customer_id, phone);
create index if not exists customer_phones_phone_idx on customer_phones (organization_id, phone);

alter table customer_phones enable row level security;
revoke all on customer_phones from public, anon, authenticated, ops_app;
drop policy if exists customer_phones_read on customer_phones;
create policy customer_phones_read on customer_phones for select
  using (organization_id = any ((select app_perm_orgs('customers:read_pii'))::uuid[]));
drop policy if exists customer_phones_insert on customer_phones;
create policy customer_phones_insert on customer_phones for insert
  with check (organization_id = any ((select app_perm_orgs('customers:update'))::uuid[]));
drop policy if exists customer_phones_delete on customer_phones;
create policy customer_phones_delete on customer_phones for delete
  using (organization_id = any ((select app_perm_orgs('customers:update'))::uuid[]));
grant select, delete on customer_phones to ops_app;
grant insert (organization_id, customer_id, phone, label, source, created_by) on customer_phones to ops_app;
