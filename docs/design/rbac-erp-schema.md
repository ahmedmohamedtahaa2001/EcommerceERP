# Operix ERP — Clean Schema with Role-Based Access (DRAFT v2)

Status: **draft for review. Not applied to any database.**
Scope: rebuild from scratch on Supabase Postgres. Existing live data is discarded.
Shipping and purchasing are out of scope for this version.

## 1. Decisions taken

| Topic | Decision |
|---|---|
| Tenancy | Each e-commerce business is a standalone **organization**. A user belongs to exactly one organization. No cross-org users. |
| Roles | Seven system roles seeded per organization (section 3). Organizations may also create custom roles. |
| Location visibility | Only roles flagged `all_locations` see every location: `org_admin` and `warehouse_supervisor`. Everyone else sees only the locations assigned to them. A user with no assignment sees none. |
| Stock transfers | Supported. Two-step: dispatch from source, then receive at destination. Goods in transit are tracked in their own bucket. |
| Negative stock | Blocked by default. Per-organization flag can allow it. |

## 2. Principles

1. **Organization-scoped everything.** Every business table has `organization_id`, RLS is enabled, and composite FKs include `organization_id`, so a row can never point at another organization's data.
2. **Permissions are data.** Roles and their permissions live in tables.
3. **Three access layers:**
   - **Module:** `orders:read` decides whether the module shows.
   - **Action:** finer keys decide what can be done inside it.
   - **Scope:** which locations, and whether personal data is visible.
4. **The database enforces access.** RLS calls `app_has_perm()` and `app_can_location()`. The API and UI mirror the same keys for display only.
5. **Four-eyes on money and stock.** A user can't approve their own refund, adjustment, or transfer receipt.
6. **Ledger, not balances.** Stock changes only through `stock_movements`, written by RPCs. `stock_balances` is a cache.
7. **Money is integer minor units (piastres) + currency code.**
8. **Audit everything** in the same transaction as the change.

## 3. Roles

Seven system roles. Each row in the matrix below is a role; a checkmark is a permission key granted to that role.

| Role | Who it is | `all_locations` | Summary |
|---|---|:-:|---|
| `org_admin` | Owner / admin of the business | ✔ | Everything, including users, roles, settings |
| `warehouse_supervisor` | Warehouse admin and shift supervisor | ✔ | All stock operations across all locations; approves adjustments, transfers, counts |
| `warehouse_staff` | Picker, receiver, counter at one site | | Receive, put away, count, transfer, within assigned locations only |
| `sales_agent` | Creates and handles orders | | Orders and customers; sees stock availability |
| `support_agent` | Customer care | | Order updates and notes, customer contact details, refund requests |
| `finance` | Accountant, COD collection | | Payments, refunds approval, finance reports, exports |
| `viewer` | Read-only analyst or manager | | Read everything except personal data |

### Permission matrix

| Permission | org_admin | warehouse_supervisor | warehouse_staff | sales_agent | support_agent | finance | viewer |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `catalog:read` | ✔ | ✔ | ✔ | ✔ | ✔ | | ✔ |
| `catalog:create` / `catalog:update` / `catalog:import` | ✔ | | | | | | |
| `catalog:export` | ✔ | | | | | ✔ | |
| `warehouses:read` | ✔ | ✔ | ✔ | | | | ✔ |
| `warehouses:manage` (locations, bins) | ✔ | ✔ | | | | | |
| `inventory:read` | ✔ | ✔ | ✔ | ✔ | | ✔ | ✔ |
| `inventory:receive` / `inventory:putaway` | ✔ | ✔ | ✔ | | | | |
| `inventory:count` | ✔ | ✔ | ✔ | | | | |
| `inventory:adjust` (submit) | ✔ | ✔ | ✔ | | | | |
| `inventory:approve` (adjustments, counts, transfer receipts with variance) | ✔ | ✔ | | | | | |
| `inventory:transfer` (create and dispatch) | ✔ | ✔ | ✔ | | | | |
| `inventory:receive_transfer` | ✔ | ✔ | ✔ | | | | |
| `inventory:export` | ✔ | ✔ | | | | ✔ | |
| `orders:read` | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| `orders:create` / `orders:update` | ✔ | | | ✔ | ✔ | | |
| `orders:cancel` | ✔ | | | ✔ | | | |
| `orders:export` | ✔ | | | | | ✔ | |
| `customers:read` | ✔ | | | ✔ | ✔ | ✔ | ✔ |
| `customers:read_pii` (phone, email, address) | ✔ | | | ✔ | ✔ | | |
| `customers:update` | ✔ | | | ✔ | ✔ | | |
| `payments:read` | ✔ | | | | ✔ | ✔ | ✔ |
| `payments:record` | ✔ | | | | | ✔ | |
| `refunds:request` | ✔ | | | | ✔ | ✔ | |
| `refunds:approve` | ✔ | | | | | ✔ | |
| `reports:read` | ✔ | ✔ | | ✔ | | ✔ | ✔ |
| `reports:finance` | ✔ | | | | | ✔ | |
| `audit:read` | ✔ | | | | | | |
| `users:read` / `users:manage` | ✔ | | | | | | |
| `roles:manage` | ✔ | | | | | | |
| `settings:manage` | ✔ | | | | | | |

Notes:
- `warehouse_staff` can move stock but can't approve it. The supervisor approves, which gives the four-eyes check on warehouse work.
- `sales_agent` sees stock levels for promising orders, but can't change stock.
- `finance` can approve refunds, but a refund requested by the same person can't be approved by them (CHECK constraint).

## 4. Tables

```sql
create extension if not exists pgcrypto;

-- =========================================================
-- 1. ORGANIZATIONS, ROLES, USERS
-- =========================================================
create table organizations (
  id                   uuid primary key default gen_random_uuid(),
  slug                 text not null unique,
  name                 text not null,
  country_code         char(2) not null default 'EG',
  currency             char(3) not null default 'EGP',
  timezone             text not null default 'Africa/Cairo',
  allow_negative_stock boolean not null default false,
  created_at           timestamptz not null default now()
);

-- Global list of permission keys, seeded from code.
create table permissions (
  key         text primary key,            -- 'orders:cancel'
  module      text not null,               -- 'orders'
  description text not null
);

create table roles (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  name            text not null,           -- 'warehouse_staff'
  display_name_ar text not null,
  display_name_en text not null,
  all_locations   boolean not null default false,
  is_system       boolean not null default false,
  created_at      timestamptz not null default now(),
  unique (organization_id, name),
  unique (id, organization_id)
);

create table role_permissions (
  organization_id uuid not null,
  role_id         uuid not null,
  permission_key  text not null references permissions(key),
  primary key (role_id, permission_key),
  foreign key (role_id, organization_id) references roles(id, organization_id) on delete cascade
);

-- One row per user (staff member). The user IS an auth.users identity.
create table users (
  id              uuid primary key references auth.users(id) on delete cascade,
  organization_id uuid not null references organizations(id) on delete cascade,
  role_id         uuid not null,
  full_name       text not null,
  job_title       text,
  phone_e164      text,
  locale          text not null default 'ar' check (locale in ('ar','en')),
  active          boolean not null default true,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (role_id, organization_id) references roles(id, organization_id)
);

-- Locations a non-admin user can act on. Ignored for roles with all_locations.
create table user_locations (
  organization_id uuid not null,
  user_id         uuid not null,
  location_id     uuid not null,
  granted_by      uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  primary key (user_id, location_id),
  foreign key (user_id, organization_id)     references users(id, organization_id) on delete cascade,
  foreign key (location_id, organization_id) references locations(id, organization_id) on delete cascade
);

-- Helpers used by RLS. security definer so they can read access tables.
create or replace function app_has_perm(p_org uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from users u
    join role_permissions rp on rp.role_id = u.role_id
    where u.id = auth.uid()
      and u.organization_id = p_org
      and u.active
      and rp.permission_key = p_perm
  );
$$;

create or replace function app_can_location(p_org uuid, p_location uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from users u
    join roles r on r.id = u.role_id
    where u.id = auth.uid()
      and u.organization_id = p_org
      and u.active
      and (
        r.all_locations
        or exists (select 1 from user_locations ul
                   where ul.user_id = u.id and ul.location_id = p_location)
      )
  );
$$;

-- =========================================================
-- 2. CATALOG
-- =========================================================
create table categories (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  parent_id       uuid,
  name_ar         text not null,
  name_en         text not null,
  unique (id, organization_id),
  foreign key (parent_id, organization_id) references categories(id, organization_id)
);

create table products (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  category_id     uuid,
  kind            text not null default 'simple' check (kind in ('simple','bundle')),
  name_ar         text not null,
  name_en         text not null,
  description_ar  text,
  description_en  text,
  brand           text,
  status          text not null default 'draft' check (status in ('draft','active','archived')),
  is_hazardous    boolean not null default false,
  created_by      uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (category_id, organization_id) references categories(id, organization_id)
);

-- Stock is tracked per variant. SKU unique per organization.
create table variants (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  product_id      uuid not null,
  sku             text not null,
  barcode         text,
  attributes      jsonb not null default '{}',     -- {"size":"M","color":"black"}
  price_minor     integer check (price_minor is null or price_minor >= 0),
  currency        char(3) not null default 'EGP',
  weight_grams    integer check (weight_grams is null or weight_grams >= 0),
  status          text not null default 'active' check (status in ('active','archived')),
  created_at      timestamptz not null default now(),
  unique (id, organization_id),
  unique (organization_id, sku),
  unique (organization_id, barcode),
  foreign key (product_id, organization_id) references products(id, organization_id) on delete cascade
);

create table bundle_components (
  organization_id      uuid not null,
  bundle_variant_id    uuid not null,
  component_variant_id uuid not null,
  quantity             integer not null check (quantity > 0),
  primary key (bundle_variant_id, component_variant_id),
  foreign key (bundle_variant_id, organization_id)    references variants(id, organization_id) on delete cascade,
  foreign key (component_variant_id, organization_id) references variants(id, organization_id),
  check (bundle_variant_id <> component_variant_id)
);

-- =========================================================
-- 3. LOCATIONS AND BINS
-- =========================================================
create table locations (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  type              text not null check (type in ('warehouse','3pl','shop','transit')),
  code              text not null,
  name              text not null,
  governorate_code  text,
  address           jsonb not null default '{}',
  capacity_units    integer check (capacity_units is null or capacity_units >= 0),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  unique (organization_id, code),
  unique (id, organization_id)
);

create table bins (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  location_id     uuid not null,
  zone            text,
  code            text not null,
  capacity_units  integer check (capacity_units is null or capacity_units >= 0),
  unique (location_id, code),
  unique (id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id) on delete cascade
);

-- =========================================================
-- 4. STOCK LEDGER, TRANSFERS, RESERVATIONS
-- =========================================================
-- Buckets:
--   on_hand     physically at this location and sellable
--   reserved    held for an order at this location
--   quarantined received, not yet verified
--   damaged     unsellable
--   in_transit  dispatched from another location, expected here
create type stock_bucket as enum ('on_hand','reserved','quarantined','damaged','in_transit');

-- Append-only ledger. Only RPCs insert here.
create table stock_movements (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null,
  location_id     uuid not null,
  bin_id          uuid,
  bucket          stock_bucket not null,
  delta           integer not null check (delta <> 0),
  reason          text not null,           -- RECEIPT, PUTAWAY, SALE, COUNT_VARIANCE, DAMAGE, LOSS, FOUND, CORRECTION, TRANSFER_OUT, TRANSFER_IN, ...
  reference_type  text,                    -- 'order', 'transfer', 'count', 'receipt', ...
  reference_id    uuid,
  actor_user_id   uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id),
  foreign key (bin_id, organization_id)      references bins(id, organization_id)
);

-- Derived cache. Written only by the stock RPCs.
create table stock_balances (
  organization_id uuid not null,
  variant_id      uuid not null,
  location_id     uuid not null,
  bucket          stock_bucket not null,
  quantity        integer not null default 0,
  updated_at      timestamptz not null default now(),
  primary key (variant_id, location_id, bucket),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

-- Transfer between two locations of the same organization.
create table stock_transfers (
  id                 uuid primary key default gen_random_uuid(),
  organization_id    uuid not null references organizations(id) on delete cascade,
  reference          text not null,        -- 'TR-00001'
  from_location_id   uuid not null,
  to_location_id     uuid not null,
  status             text not null default 'draft'
                     check (status in ('draft','in_transit','received','partially_received','cancelled')),
  created_by         uuid not null references auth.users(id),
  dispatched_by      uuid references auth.users(id),
  dispatched_at      timestamptz,
  received_by        uuid references auth.users(id),
  received_at        timestamptz,
  notes              text,
  created_at         timestamptz not null default now(),
  unique (organization_id, reference),
  unique (id, organization_id),
  foreign key (from_location_id, organization_id) references locations(id, organization_id),
  foreign key (to_location_id, organization_id)   references locations(id, organization_id),
  check (from_location_id <> to_location_id),
  check (received_by is null or received_by <> dispatched_by)   -- four-eyes on receipt
);

create table stock_transfer_lines (
  organization_id uuid not null,
  transfer_id     uuid not null,
  variant_id      uuid not null,
  quantity_sent   integer not null check (quantity_sent > 0),
  quantity_received integer not null default 0 check (quantity_received >= 0),
  primary key (transfer_id, variant_id),
  foreign key (transfer_id, organization_id) references stock_transfers(id, organization_id) on delete cascade,
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  check (quantity_received <= quantity_sent)
);

-- Holds against on_hand for a specific order line.
create table stock_reservations (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  variant_id      uuid not null,
  location_id     uuid not null,
  order_item_id   uuid not null,
  quantity        integer not null check (quantity > 0),
  status          text not null default 'active' check (status in ('active','released','consumed')),
  created_at      timestamptz not null default now(),
  foreign key (variant_id, organization_id)  references variants(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

-- =========================================================
-- 5. CUSTOMERS
-- =========================================================
create table customers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  phone_e164      text not null,           -- identity key, '+201012345678'
  phone_raw       text,                    -- as typed, kept for audit
  full_name       text,
  email           text,
  tags            text[] not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, phone_e164),
  unique (id, organization_id)
);

create table addresses (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  customer_id      uuid not null,
  line1            text not null,
  line2            text,
  city             text,
  governorate_code text,
  raw_governorate  text,
  created_at       timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (customer_id, organization_id) references customers(id, organization_id) on delete cascade
);

-- =========================================================
-- 6. ORDERS
-- =========================================================
create table order_number_counters (
  organization_id uuid primary key references organizations(id) on delete cascade,
  next_number     integer not null default 10001
);

create table orders (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  order_number      text not null,         -- 'OP-10001'
  customer_id       uuid not null,
  location_id       uuid,                  -- fulfilment location, set at validation
  status            text not null default 'pending'
                    check (status in ('pending','validated','on_hold','confirmed',
                                      'label_created','shipped','delivered',
                                      'returned','cancelled')),
  payment_method    text not null check (payment_method in ('cod','prepaid')),
  ship_to           jsonb not null,        -- snapshot of the address at order time
  currency          char(3) not null default 'EGP',
  subtotal_minor    integer not null default 0 check (subtotal_minor >= 0),
  discount_minor    integer not null default 0 check (discount_minor >= 0),
  shipping_minor    integer not null default 0 check (shipping_minor >= 0),
  total_minor       integer not null default 0 check (total_minor >= 0),
  channel           text not null default 'manual',
  external_order_id text,
  idempotency_key   text,
  idempotency_hash  text,
  created_by        uuid references auth.users(id),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, order_number),
  unique (organization_id, idempotency_key),
  unique (organization_id, channel, external_order_id),
  unique (id, organization_id),
  foreign key (customer_id, organization_id) references customers(id, organization_id),
  foreign key (location_id, organization_id) references locations(id, organization_id)
);

create table order_items (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  order_id         uuid not null,
  variant_id       uuid not null,
  sku_snapshot     text not null,
  name_snapshot    text not null,
  quantity         integer not null check (quantity > 0),
  unit_price_minor integer not null check (unit_price_minor >= 0),
  unique (id, organization_id),
  foreign key (order_id, organization_id)   references orders(id, organization_id) on delete cascade,
  foreign key (variant_id, organization_id) references variants(id, organization_id)
);

create table order_events (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  order_id         uuid not null,
  event_type       text not null,
  from_status      text,
  to_status        text,
  note             text,
  customer_visible boolean not null default false,
  actor_user_id    uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  foreign key (order_id, organization_id) references orders(id, organization_id) on delete cascade
);

create table payments (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  order_id        uuid not null,
  method          text not null check (method in ('cod','prepaid')),
  expected_minor  integer not null check (expected_minor >= 0),
  collected_minor integer not null default 0 check (collected_minor >= 0),
  status          text not null default 'pending'
                  check (status in ('pending','collected','failed','returned','refunded')),
  recorded_by     uuid references auth.users(id),
  created_at      timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (order_id, organization_id) references orders(id, organization_id) on delete cascade
);

create table refunds (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  payment_id      uuid not null,
  amount_minor    integer not null check (amount_minor > 0),
  reason          text not null,
  status          text not null default 'requested'
                  check (status in ('requested','approved','rejected','paid')),
  requested_by    uuid not null references auth.users(id),
  approved_by     uuid references auth.users(id),
  decided_at      timestamptz,
  created_at      timestamptz not null default now(),
  foreign key (payment_id, organization_id) references payments(id, organization_id),
  check (approved_by is null or approved_by <> requested_by)
);

-- =========================================================
-- 7. AUDIT AND EVENTS (append-only)
-- =========================================================
create table audit_logs (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  actor_user_id   uuid references auth.users(id),
  action          text not null,           -- 'inventory:approve'
  object_type     text not null,           -- 'stock_transfer'
  object_id       uuid,
  before          jsonb,
  after           jsonb,
  request_id      text,
  created_at      timestamptz not null default now()
);

create table outbox_events (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  event_type      text not null,           -- 'order.validated'
  payload         jsonb not null,
  created_at      timestamptz not null default now(),
  dispatched_at   timestamptz
);

revoke update, delete on audit_logs, stock_movements, order_events from authenticated, anon;
```

## 5. RLS pattern

Each business table follows the same shape. Example for `orders`:

```sql
alter table orders enable row level security;

create policy orders_select on orders for select
  using (app_has_perm(organization_id, 'orders:read')
         and (location_id is null or app_can_location(organization_id, location_id)));

create policy orders_insert on orders for insert
  with check (app_has_perm(organization_id, 'orders:create'));

create policy orders_update on orders for update
  using (app_has_perm(organization_id, 'orders:update')
         and (location_id is null or app_can_location(organization_id, location_id)))
  with check (app_has_perm(organization_id, 'orders:update'));

-- No delete policy. Cancel is a status change behind orders:cancel.
```

Location-scoped tables (`stock_balances`, `stock_movements`, `stock_transfers`, `stock_reservations`) use `app_can_location` on `location_id`. Transfers need both `from_location_id` and `to_location_id` in scope to be created.

Personal data: `customers` has no direct read for roles without `customers:read_pii`. A view `customers_public` returns phone, email, and address masked. Access to the base table requires `customers:read_pii`.

## 6. Stock RPCs

Stock changes happen only through these functions. Each checks permission, location scope, and writes the audit log.

- `post_stock_movement(...)`: manual adjustments and counts. Requires `inventory:adjust`. Count variances and adjustments above a threshold need `inventory:approve`, and the approver must differ from the submitter.
- `create_transfer(...)`: draft transfer. Requires `inventory:transfer` and scope on both locations.
- `dispatch_transfer(id)`: moves quantity from source `on_hand` to destination `in_transit`, writes `TRANSFER_OUT` and `TRANSFER_IN` movements with reference `transfer`. Requires `inventory:transfer` and scope on the source.
- `receive_transfer(id, lines)`: moves quantity from destination `in_transit` to `on_hand` (or `quarantined` for damaged lines). Requires `inventory:receive_transfer` and scope on the destination. Receiver must differ from dispatcher (CHECK on the table).
- `cancel_transfer(id)`: draft only, or a dispatched transfer returned to source. Requires `inventory:transfer`.

Transfer flow in buckets:

```
Source location          Destination location
on_hand  -qty  ──dispatch──▶  in_transit  +qty
                                  │
                             receive (ok)
                                  ▼
                              on_hand  +qty   (in_transit −qty)
```

## 7. Data flow with permissions

| Step | Who | Writes |
|---|---|---|
| Create order | `orders:create` | `orders`, `order_items`, `customers`, `addresses`, `order_number_counters`, `audit_logs`, `outbox_events` |
| Validate and reserve | `orders:update` and location scope | `stock_reservations`, `stock_movements` (via RPC), `order_events` |
| Cancel | `orders:cancel` | release reservations, movements, `order_events` |
| Record COD collection | `payments:record` | `payments`, `order_events` |
| Request refund | `refunds:request` | `refunds` (`requested`) |
| Approve refund | `refunds:approve`, not the requester | `refunds` (`approved`) |
| Receive stock | `inventory:receive` / `putaway` | `stock_movements` (RECEIPT, PUTAWAY) |
| Count and adjust | `inventory:count`, `inventory:adjust` submits, `inventory:approve` approves | `stock_movements` (COUNT_VARIANCE) |
| Transfer stock | `inventory:transfer` dispatches, `inventory:receive_transfer` receives | `stock_transfers`, `stock_transfer_lines`, `stock_movements` (TRANSFER_OUT/IN) |

## 8. Still open

1. **Custom roles:** the schema supports them. Do you want them in v1, or only the seven system roles? My default: system roles only in v1, custom roles later.
2. **Approval threshold:** do all adjustments need supervisor approval, or only those above a value or quantity? My default: all count variances, and any adjustment above 10 units.
3. **Negative stock:** blocked by default, with a per-organization flag. OK?
4. **Shipping and purchasing:** later, as agreed.

Once you approve this draft, I'll write the implementation plan. I'd test it on a fresh Supabase project before anything touches your current data.
