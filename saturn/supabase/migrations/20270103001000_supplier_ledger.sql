-- What the business owes its suppliers (G20). Every bill, payment, return,
-- credit, refund, correction and opening balance is one row that is only ever
-- added; the balance is their sum, so no balance is stored. A mistake gets one
-- equal, opposite row. Which payment covers which bill is a second list, also
-- only added to.
-- These rows are debts, not costs: they never change a product cost, stock, a
-- business cost or a profit figure. Additive.
-- Going back: export, drop the four tables and cash_movements.supplier_entry_id,
-- and put the two old checks of cash_movements back (20270103000900).
-- Design: madar-rea/modules/purchases-suppliers/saturn-design.md

set local lock_timeout = '5s';

create unique index if not exists suppliers_org_id_key on suppliers (organization_id, id);
create unique index if not exists purchase_orders_org_id_key on purchase_orders (organization_id, id);
create unique index if not exists po_lines_org_id_key on po_lines (organization_id, id);

create table if not exists supplier_entries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  supplier_id uuid not null,
  kind text not null check (kind in ('opening', 'bill', 'payment', 'return', 'credit_note', 'refund', 'adjustment')),
  -- Above 0: the business owes more. Below 0: it owes less.
  amount_minor bigint not null check (amount_minor <> 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  occurred_on date not null,
  due_on date,
  -- The supplier's own number on the paper.
  document_number text,
  -- The bill a return or credit note belongs to.
  bill_id uuid,
  note text,
  reverses_id uuid,
  reverse_reason text,
  request_key text,
  request_body jsonb,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, supplier_id) references suppliers (organization_id, id),
  foreign key (organization_id, bill_id) references supplier_entries (organization_id, id),
  foreign key (organization_id, reverses_id) references supplier_entries (organization_id, id),
  check ((reverses_id is null) = (reverse_reason is null)),
  check (kind <> 'bill' or document_number is not null),
  check (kind not in ('opening', 'adjustment') or note is not null),
  check (case
    when kind in ('bill', 'refund') then (amount_minor > 0) = (reverses_id is null)
    when kind in ('payment', 'return', 'credit_note') then (amount_minor < 0) = (reverses_id is null)
    else true end)
);
create unique index if not exists supplier_entries_key on supplier_entries (organization_id, request_key) where request_key is not null;
create unique index if not exists supplier_entries_one_reversal on supplier_entries (reverses_id) where reverses_id is not null;
create index if not exists supplier_entries_supplier_idx on supplier_entries (organization_id, supplier_id, occurred_on desc, created_at desc);
create index if not exists supplier_entries_bill_idx on supplier_entries (bill_id) where bill_id is not null;

-- What a bill is made of, and what a return gave back.
create table if not exists supplier_entry_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  entry_id uuid not null,
  kind text not null check (kind in ('goods', 'freight', 'customs', 'tax', 'other', 'discount', 'returned')),
  po_line_id uuid,
  -- For a cost that belongs to an order but not to one of its lines.
  po_id uuid,
  bill_line_id uuid,
  description text,
  quantity integer check (quantity > 0),
  unit_cost_minor bigint check (unit_cost_minor >= 0),
  amount_minor bigint not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, entry_id) references supplier_entries (organization_id, id),
  foreign key (organization_id, po_line_id) references po_lines (organization_id, id),
  foreign key (organization_id, po_id) references purchase_orders (organization_id, id),
  foreign key (organization_id, bill_line_id) references supplier_entry_lines (organization_id, id),
  check (kind not in ('goods', 'returned') or (quantity is not null and unit_cost_minor is not null and amount_minor = quantity * unit_cost_minor)),
  check ((kind = 'returned') = (bill_line_id is not null)),
  check (po_line_id is null or kind = 'goods'),
  check (case when kind = 'discount' then amount_minor < 0 else amount_minor >= 0 end)
);
create index if not exists supplier_entry_lines_entry_idx on supplier_entry_lines (entry_id);
create index if not exists supplier_entry_lines_po_line_idx on supplier_entry_lines (po_line_id) where po_line_id is not null;
create index if not exists supplier_entry_lines_bill_line_idx on supplier_entry_lines (bill_line_id) where bill_line_id is not null;

-- How much of a payment, return or credit covers which bill. Undone with an
-- equal row below 0 and a reason.
create table if not exists supplier_allocations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  credit_id uuid not null,
  debit_id uuid not null,
  amount_minor bigint not null check (amount_minor <> 0),
  reason text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, credit_id) references supplier_entries (organization_id, id),
  foreign key (organization_id, debit_id) references supplier_entries (organization_id, id),
  check (credit_id <> debit_id),
  check (amount_minor > 0 or reason is not null)
);
create index if not exists supplier_allocations_credit_idx on supplier_allocations (credit_id);
create index if not exists supplier_allocations_debit_idx on supplier_allocations (debit_id);

-- The supplier's own figure on a day, next to what SATURN said then.
create table if not exists supplier_statement_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  supplier_id uuid not null,
  as_of date not null,
  currency text not null,
  their_minor bigint not null,
  our_minor bigint not null,
  note text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, supplier_id) references suppliers (organization_id, id)
);
create index if not exists supplier_statement_checks_idx on supplier_statement_checks (organization_id, supplier_id, created_at desc);

-- Owner and finance only, as for cash accounts. Rows can be added, never changed.
do $$
declare t text;
begin
  foreach t in array array['supplier_entries', 'supplier_entry_lines', 'supplier_allocations', 'supplier_statement_checks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I on %I', t || '_read', t);
    execute format('create policy %I on %I for select using (organization_id = any ((select app_perm_orgs(''reports:finance''))::uuid[]))', t || '_read', t);
    execute format('drop policy if exists %I on %I', t || '_insert', t);
    execute format('create policy %I on %I for insert with check (organization_id = any ((select app_perm_orgs(''reports:finance''))::uuid[]))', t || '_insert', t);
    execute format('revoke all on %I from public, anon, authenticated, ops_app', t);
    execute format('grant select, insert on %I to ops_app', t);
  end loop;
end $$;

-- Money paid to a supplier, or given back by one, moves the cash account in the
-- same step as the supplier's balance.
alter table cash_movements add column if not exists supplier_entry_id uuid;
do $$
declare c text;
begin
  if not exists (select 1 from pg_constraint where conname = 'cash_movements_supplier_entry_fkey') then
    alter table cash_movements add constraint cash_movements_supplier_entry_fkey
      foreign key (organization_id, supplier_entry_id) references supplier_entries (organization_id, id);
  end if;
  for c in select conname from pg_constraint
            where conrelid = 'cash_movements'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%owner_in%' loop
    execute format('alter table cash_movements drop constraint %I', c);
  end loop;
end $$;
alter table cash_movements add constraint cash_movements_kind_check check (kind in
  ('opening', 'owner_in', 'owner_out', 'expense', 'bank_fee', 'count_difference', 'transfer', 'payout', 'supplier_payment', 'supplier_refund'));
alter table cash_movements drop constraint if exists cash_movements_supplier_check;
alter table cash_movements add constraint cash_movements_supplier_check
  check ((kind in ('supplier_payment', 'supplier_refund')) = (supplier_entry_id is not null));
create index if not exists cash_movements_supplier_idx on cash_movements (supplier_entry_id) where supplier_entry_id is not null;

-- Finance reads purchase orders but not the catalog, so an order line had no
-- name for them. This gives only the SKU, only to who may read purchases.
create or replace function app_purchased_sku(p_org uuid, p_variant uuid)
returns text language sql stable security definer set search_path = public as $$
  select v.sku from variants v
   where v.organization_id = p_org and v.id = p_variant
     and (app_is_privileged_context() or app_has_perm(p_org, 'purchasing:read'));
$$;
revoke all on function app_purchased_sku(uuid, uuid) from public, anon, authenticated;
grant execute on function app_purchased_sku(uuid, uuid) to ops_app;
