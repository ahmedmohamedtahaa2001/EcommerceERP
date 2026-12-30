-- Goods that arrived but are not on a shelf yet get their own stock bucket,
-- "incoming". They used to be added to "quarantined" alone, which is
-- subtracted from what can be sold, so every arrival made good stock look
-- sold out. From now on "quarantined" and "damaged" always mean: counted in
-- on hand, but not sellable (a held fabric roll, for example).
-- Going back: the opposite movements (reason RECEIPT_TO_INCOMING) undo step 3.
-- Design: madar-rea/modules/purchases-suppliers/saturn-design.md

set local lock_timeout = '5s';

-- 1. One press of a button is one receipt, and a wrong one can be undone.
alter table receipts
  add column if not exists request_key text,
  add column if not exists voided_at   timestamptz,
  add column if not exists voided_by   uuid references users(id) on delete set null,
  add column if not exists void_reason text;
create unique index if not exists receipts_request_key
  on receipts (organization_id, request_key) where request_key is not null;
-- The order line a receipt line counted for, so undoing takes it off the right one.
alter table receipt_lines add column if not exists po_line_id uuid references po_lines(id) on delete set null;

-- 2. Which units went to which shelf. A line can be split over shelves.
create table if not exists receipt_releases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  receipt_id uuid not null references receipts(id) on delete cascade,
  receipt_line_id uuid not null references receipt_lines(id) on delete cascade,
  bin_id uuid references bins(id) on delete set null,
  quantity integer not null check (quantity > 0),
  request_key text,
  actor_type text,
  actor_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists receipt_releases_line_idx on receipt_releases (organization_id, receipt_line_id);
create unique index if not exists receipt_releases_request_key
  on receipt_releases (organization_id, request_key) where request_key is not null;

alter table receipt_releases enable row level security;
drop policy if exists receipt_releases_read on receipt_releases;
create policy receipt_releases_read on receipt_releases for select
  using (organization_id = any ((select app_any_perm_orgs(array['inventory:read', 'purchasing:read']))::uuid[]));
drop policy if exists receipt_releases_insert on receipt_releases;
create policy receipt_releases_insert on receipt_releases for insert
  with check (organization_id = any ((select app_any_perm_orgs(array['inventory:receive', 'inventory:putaway', 'inventory:approve']))::uuid[]));
revoke all on receipt_releases from public, anon, authenticated;
grant select, insert on receipt_releases to ops_app;

-- 3. Move what is waiting today, through the ledger. Only what the ledger
-- itself booked for a receipt, and never more than the bucket holds: a place
-- where the two disagree is left alone for a person to look at.
with waiting as (
  select m.organization_id, m.location_id, m.variant_id, m.reference, sum(m.delta)::int as qty, min(m.created_at) as since
    from stock_movements m
   where m.bucket = 'quarantined' and m.reason in ('RECEIPT', 'RECEIPT_RELEASE', 'RECEIPT_TO_INCOMING')
     and m.location_id is not null
   group by 1, 2, 3, 4 having sum(m.delta) > 0
), fits as (
  select w.*, sum(w.qty) over (partition by w.organization_id, w.location_id, w.variant_id order by w.since, w.reference) as running,
         b.quantity as held
    from waiting w
    join stock_balances b on b.organization_id = w.organization_id and b.location_id = w.location_id
                         and b.variant_id = w.variant_id and b.bucket = 'quarantined'
), moved as (
  insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason, reference)
  select f.organization_id, f.variant_id, f.location_id, side.bucket, side.sign * f.qty, 'RECEIPT_TO_INCOMING', f.reference
    from fits f cross join (values ('quarantined', -1), ('incoming', 1)) as side(bucket, sign)
   where f.running <= f.held
  returning organization_id, variant_id, location_id, bucket, delta
)
insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity)
select organization_id, variant_id, location_id, bucket, sum(delta)::int from moved group by 1, 2, 3, 4
on conflict (variant_id, location_id, bucket)
do update set quantity = stock_balances.quantity + excluded.quantity, updated_at = now();
