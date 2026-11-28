-- =============================================================================
-- Botopia comparison: approvals, B2B quotations, and richer leads.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Approvals: any action the system or a person proposes that needs a
--    second pair of eyes (a big discount on a quote, a refund, a reorder, a
--    customer message). Created as a request with an owner; approved or
--    rejected with a reason; the decision is audited.
-- -----------------------------------------------------------------------------
create table approval_requests (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  kind            text not null check (kind ~ '^[a-z][a-z0-9_.]{1,59}$'),
  subject_type    text not null,
  subject_id      uuid,
  summary         text not null check (length(summary) between 1 and 500),
  payload         jsonb not null default '{}'::jsonb,
  amount_minor    bigint,
  status          text not null default 'pending' check (status in ('pending','approved','rejected','cancelled')),
  requested_by    uuid references users(id) on delete set null,
  decided_by      uuid references users(id) on delete set null,
  decision_reason text,
  created_at      timestamptz not null default now(),
  decided_at      timestamptz
);
create index approval_requests_pending_idx on approval_requests (organization_id, created_at) where status = 'pending';
create index approval_requests_subject_idx on approval_requests (organization_id, subject_type, subject_id);

-- -----------------------------------------------------------------------------
-- 2. Quotations (wholesale / B2B): built from the catalogue, sent, accepted
--    (becomes an order) or lost / expired.
-- -----------------------------------------------------------------------------
create table quotes (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  quote_number     text not null,
  customer_id      uuid references customers(id) on delete set null,
  lead_id          uuid references leads(id) on delete set null,
  status           text not null default 'draft'
                     check (status in ('draft','pending_approval','approved','sent','accepted','lost','expired')),
  currency         text not null default 'EGP',
  subtotal_minor   bigint not null default 0,
  discount_minor   bigint not null default 0 check (discount_minor >= 0),
  total_minor      bigint not null default 0,
  valid_until      date,
  notes            text,
  lost_reason      text,
  order_id         uuid references orders(id) on delete set null,
  approval_id      uuid references approval_requests(id) on delete set null,
  created_by       uuid references users(id) on delete set null,
  sent_at          timestamptz,
  decided_at       timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, quote_number)
);
create index quotes_status_idx on quotes (organization_id, status, created_at desc);

create table quote_lines (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  quote_id         uuid not null references quotes(id) on delete cascade,
  variant_id       uuid not null references variants(id),
  sku              text not null,
  description      text,
  quantity         integer not null check (quantity > 0),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  line_total_minor bigint not null
);
create index quote_lines_quote_idx on quote_lines (quote_id);

-- -----------------------------------------------------------------------------
-- 3. Leads: what to record from a chat (source, the request, the next step
--    and its date, a short summary), response tracking for SLA routing, and
--    "an old customer is back".
-- -----------------------------------------------------------------------------
alter table leads
  add column source            text,
  add column summary           text check (summary is null or length(summary) <= 1000),
  add column quantity          integer check (quantity is null or quantity > 0),
  add column next_step         text check (next_step is null or length(next_step) <= 300),
  add column next_step_at      timestamptz,
  add column assigned_at       timestamptz,
  add column first_response_at timestamptz,
  add column returning_customer boolean not null default false,
  add column reassign_count    integer not null default 0;
create index leads_open_unanswered_idx on leads (organization_id, assigned_at)
  where first_response_at is null and stage in ('new','assigned');

-- -----------------------------------------------------------------------------
-- 4. Row-level security.
-- -----------------------------------------------------------------------------
alter table approval_requests enable row level security;
alter table quotes enable row level security;
alter table quote_lines enable row level security;

-- Anyone who can work on orders may see and raise approvals; deciding is
-- checked in the API (managers / owners), and the database requires
-- orders:update for any change.
create policy approval_requests_read on approval_requests for select
  using (app_has_perm(organization_id, 'orders:read'));
create policy approval_requests_insert on approval_requests for insert
  with check (app_has_perm(organization_id, 'orders:create'));
create policy approval_requests_update on approval_requests for update
  using (app_has_perm(organization_id, 'orders:update'))
  with check (app_has_perm(organization_id, 'orders:update'));

create policy quotes_read on quotes for select using (app_has_perm(organization_id, 'orders:read'));
create policy quotes_insert on quotes for insert with check (app_has_perm(organization_id, 'orders:create'));
create policy quotes_update on quotes for update
  using (app_has_perm(organization_id, 'orders:create'))
  with check (app_has_perm(organization_id, 'orders:create'));
create policy quotes_delete on quotes for delete
  using (app_has_perm(organization_id, 'orders:create') and status = 'draft');

create policy quote_lines_read on quote_lines for select using (app_has_perm(organization_id, 'orders:read'));
create policy quote_lines_write on quote_lines for insert with check (app_has_perm(organization_id, 'orders:create'));
create policy quote_lines_delete on quote_lines for delete using (app_has_perm(organization_id, 'orders:create'));

revoke all on approval_requests, quotes, quote_lines from public, anon, authenticated;
grant select, insert, update on approval_requests to ops_app;
grant select, insert, update, delete on quotes, quote_lines to ops_app;
