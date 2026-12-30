-- Where the business's cash is (G19): boxes, bank accounts, wallets, cash with
-- staff. Movements are only added and a balance is always their sum, so there
-- is no second number to go wrong. A mistake gets one equal, opposite row.
-- Nothing here changes an order, a cost or a profit figure. Additive.
-- Going back: export, then drop the two tables.
-- Design: madar-rea/modules/accounts/saturn-design.md

set local lock_timeout = '5s';

create table if not exists cash_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  kind text not null check (kind in ('cash', 'bank', 'wallet', 'staff')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  holder text,
  active boolean not null default true,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index if not exists cash_accounts_name on cash_accounts (organization_id, lower(btrim(name))) where active;

create table if not exists cash_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  account_id uuid not null,
  amount_minor bigint not null check (amount_minor <> 0),
  kind text not null check (kind in ('opening', 'owner_in', 'owner_out', 'expense', 'bank_fee', 'count_difference', 'transfer', 'payout')),
  occurred_on date not null,
  note text,
  -- Both sides of a transfer carry the same group.
  group_id uuid,
  payout_id uuid references courier_payouts(id) on delete cascade,
  reverses_id uuid references cash_movements(id) on delete cascade,
  reverse_reason text,
  request_key text,
  request_body jsonb,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- An account of another business can't be named here.
  foreign key (organization_id, account_id) references cash_accounts (organization_id, id) on delete cascade,
  check ((kind = 'transfer') = (group_id is not null)),
  check ((kind = 'payout') = (payout_id is not null)),
  check ((reverses_id is null) = (reverse_reason is null))
);
create unique index if not exists cash_movements_key on cash_movements (organization_id, request_key) where request_key is not null;
create unique index if not exists cash_movements_one_reversal on cash_movements (reverses_id) where reverses_id is not null;
create index if not exists cash_movements_account_idx on cash_movements (account_id, occurred_on desc, created_at desc);
create index if not exists cash_movements_payout_idx on cash_movements (payout_id) where payout_id is not null;

-- The same right as business costs: the owner and finance. Reading payments is
-- not enough, because sales staff can do that.
do $$
declare t text;
begin
  foreach t in array array['cash_accounts', 'cash_movements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''reports:finance''))::uuid[]))', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''reports:finance''))::uuid[]))', t || '_insert', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
    execute format('grant select, insert on %I to ops_app', t);
  end loop;
end $$;

-- A movement can't be changed. An account's kind and currency can't either.
drop policy if exists cash_accounts_update on cash_accounts;
create policy cash_accounts_update on cash_accounts for update
  using (organization_id = any ((select app_perm_orgs('reports:finance'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('reports:finance'))::uuid[]));
grant update (name, holder, active) on cash_accounts to ops_app;
