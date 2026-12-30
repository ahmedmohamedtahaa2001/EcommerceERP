-- Stock counts a person can trust (G14): who counted, what the system held at
-- that moment, who approved. The difference is measured against the stock at
-- the moment of counting, so sales made before the approval stay right.
-- Additive. Counts already approved are not touched.

set local lock_timeout = '5s';

alter table cycle_counts add column if not exists counted_by uuid references users(id) on delete set null;
-- On hand in the system when the count was saved; null on older counts.
alter table cycle_counts add column if not exists stock_qty integer;
alter table cycle_counts add column if not exists approved_at timestamptz;
alter table cycle_counts add column if not exists rejected_by uuid references users(id) on delete set null;
alter table cycle_counts add column if not exists rejected_at timestamptz;
alter table cycle_counts add column if not exists reject_reason text;

-- One open count per item and place. Any extra open one holds no numbers.
update cycle_counts c set status = 'rejected', rejected_at = now(), reject_reason = 'duplicate'
 where c.status = 'open' and exists (
   select 1 from cycle_counts d
    where d.organization_id = c.organization_id and d.location_id = c.location_id and d.variant_id = c.variant_id
      and d.status = 'open' and (d.created_at, d.id) < (c.created_at, c.id));
create unique index if not exists cycle_counts_one_open
  on cycle_counts (organization_id, location_id, variant_id) where status = 'open';
create index if not exists cycle_counts_status_idx on cycle_counts (organization_id, status, created_at desc);
