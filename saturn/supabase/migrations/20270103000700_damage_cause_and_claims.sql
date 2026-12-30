-- Who caused the damage, and claims a person can follow (G17). A claim records
-- what we ask the courier for and what they agreed to pay; it moves no money.
-- Additive. The server requires a cause for damaged and rejected units; the
-- table doesn't, because older rows have none and must stay "not recorded".
-- Going back: the new columns can stay; drop the index.

set local lock_timeout = '5s';

alter table return_inspections add column if not exists cause text;
alter table return_inspections drop constraint if exists return_inspections_cause_check;
alter table return_inspections add constraint return_inspections_cause_check
  check (cause is null or cause in ('courier', 'warehouse', 'customer', 'supplier', 'unknown'));

alter table claims add column if not exists order_id uuid references orders(id) on delete cascade;
alter table claims add column if not exists return_id uuid references returns(id) on delete set null;
alter table claims add column if not exists claimed_minor bigint check (claimed_minor is null or claimed_minor > 0);
alter table claims add column if not exists agreed_minor bigint check (agreed_minor is null or agreed_minor > 0);
alter table claims add column if not exists currency text;
alter table claims add column if not exists answer text;
alter table claims add column if not exists created_by uuid references users(id) on delete set null;
alter table claims add column if not exists sent_at timestamptz;

-- One running claim per order and kind. Older rows have no order, so none can break it.
create unique index if not exists claims_one_running on claims (organization_id, order_id, type)
  where order_id is not null and status in ('open', 'sent');
create index if not exists claims_return_idx on claims (return_id) where return_id is not null;
