-- Money the courier really paid the business, entered by hand (G03, first part).
-- Three facts stay apart: what a statement says was collected, what the courier
-- kept as fees, and what reached the business. A payout is never edited: a
-- wrong one is reversed by an equal, opposite row. Nothing here changes an
-- order, a payment or a profit figure. Additive; needs no statement import.
-- Design: madar-rea/modules/collections/saturn-design.md

set local lock_timeout = '5s';

create table if not exists courier_payouts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  carrier text not null check (carrier ~ '^[a-z0-9_-]{2,40}$'),
  -- The day the money arrived, as the bank or the cash receipt says.
  received_on date not null,
  amount_minor bigint not null check (amount_minor <> 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  reference text,
  note text,
  reverses_id uuid references courier_payouts(id) on delete cascade,
  reverse_reason text,
  request_key text,
  request_body jsonb,
  -- Why it differs from the statements, when a person accepts the difference.
  explanation text,
  explained_by uuid references users(id) on delete set null,
  explained_at timestamptz,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint courier_payouts_sign_check check ((reverses_id is null and amount_minor > 0) or (reverses_id is not null and amount_minor < 0 and reverse_reason is not null))
);
create unique index if not exists courier_payouts_key on courier_payouts (organization_id, request_key) where request_key is not null;
create unique index if not exists courier_payouts_one_reversal on courier_payouts (reverses_id) where reverses_id is not null;
create index if not exists courier_payouts_recent_idx on courier_payouts (organization_id, received_on desc);

-- Which statements a payout paid, and how much of each: a statement may be
-- paid in parts, and one payout may cover several.
create table if not exists courier_payout_statements (
  payout_id uuid not null references courier_payouts(id) on delete cascade,
  file_id uuid not null references settlement_files(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  amount_minor bigint not null check (amount_minor > 0),
  linked_by uuid references users(id) on delete set null,
  linked_at timestamptz not null default now(),
  primary key (payout_id, file_id)
);
create index if not exists courier_payout_statements_file_idx on courier_payout_statements (file_id);

do $$
declare t text;
begin
  foreach t in array array['courier_payouts', 'courier_payout_statements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''payments:read''))::uuid[]))', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''payments:record''))::uuid[]))', t || '_insert', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
    execute format('grant select, insert on %I to ops_app', t);
  end loop;
end $$;

-- The money itself can't be changed: only the explanation can be written later.
drop policy if exists courier_payouts_explain on courier_payouts;
create policy courier_payouts_explain on courier_payouts for update
  using (organization_id = any ((select app_perm_orgs('payments:record'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('payments:record'))::uuid[]));
grant update (explanation, explained_by, explained_at) on courier_payouts to ops_app;
-- A link is a remark about money, not money: a wrong one may be taken off.
drop policy if exists courier_payout_statements_delete on courier_payout_statements;
create policy courier_payout_statements_delete on courier_payout_statements for delete
  using (organization_id = any ((select app_perm_orgs('payments:record'))::uuid[]));
grant delete on courier_payout_statements to ops_app;
