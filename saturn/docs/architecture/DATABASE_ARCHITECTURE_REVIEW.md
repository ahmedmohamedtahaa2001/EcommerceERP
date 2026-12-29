# SATURN database architecture review

Date: 2026-12-29. Scope: the database that results from all 50 migrations in ERP-cod (`32c0ee1704`; ERP-ops holds the same 50 files), plus `20261228000400` from ERP-qa.

**How this was checked.** The project's own runner applied the migrations to an empty throwaway PostgreSQL 16.15, and the facts below come from its catalog. A second run applied 0 files. A second database was built up to live main's last migration (`20261222000200`) and filled with 6,795 made-up orders to time the pending migrations. **The live database was not read.** Section 9 lists the read-only checks it needs. Row counts for the real store come from the shared brief.

Paths are inside `saturn/`; `M/` means `supabase/migrations/`, `C/` means `apps/api/src/contexts/`.

## 1. Short answers

1. **Isolation between businesses is good at the row-reading level.** All 132 tables have row-level security (RLS). No table with an `organization_id` lacks it. One gap: 85 foreign keys do not check that the other row belongs to the same business.
2. **One security hole to close in this release (P0).** Anyone holding the public Supabase key could queue a change to the store's Shopify stock, if Supabase's REST API is switched on. One `revoke` line fixes it (section 5, D1).
3. **Tracking numbers are unique per business, not globally**, and only on `shipments`. The tracking numbers saved from Shopify have no uniqueness.
4. **A small additive migration is enough for this release.** No new table is needed. The 70 historical links can be read from existing columns. Section 7 has the tested SQL.
5. **The pending migrations are fast on ~7,000 orders** (slowest statement 45 ms in the simulation). The danger is the time *between* migrating and deploying, not the locks (section 6).

## 2. What the catalog holds

| Fact | Count |
| --- | --- |
| Tables / views / database enum types | 132 / 0 / 0 |
| Tables with RLS on | 132 (`platform_admins`, `platform_audit_log` have no policy, so only the server can read them) |
| RLS policies / triggers | 476 / 21 |
| Foreign keys / CHECKs / unique constraints | 295 / 167 / 49 |
| Indexes | 409 |
| CHECKs not validated | 1 (`products_kind_check`) |
| Tables without `organization_id` | 5: `organizations`, `permissions`, `users`, `platform_admins`, `platform_audit_log` |

- RLS is not "forced", so the table owner and background jobs bypass it. That is by design: background code must filter by `organization_id` itself (`apps/api/src/infrastructure/supabase/with-org.ts`).
- The API acts for people as `ops_app`, which is not a superuser and cannot bypass RLS. `anon` and `authenticated` have no table rights.
- `audit_log` is append-only for `ops_app` (read and insert only). `variant_costs` is too. `order_events` and `stock_movements` are **not**: `ops_app` may update and delete them.
- There is no soft delete convention. History is kept by status words and by the audit log.
- Every `security definer` function sets `search_path=public`. `app_is_privileged_context` and `trg_shopify_import_financial_status` set none, but neither is `security definer`.

## 3. Exact definitions the release depends on

RLS shorthand: **R** read, **W** insert, update and delete. "any of" means one of those permissions in that business.

### 3.1 `shipments`: a confirmed parcel

| Column | Type | Null | Default |
| --- | --- | --- | --- |
| id | uuid PK | no | gen_random_uuid() |
| organization_id | uuid → organizations, cascade | no | |
| order_id | uuid → orders(id), cascade | no | |
| sequence | integer | no | 1 |
| carrier | text | no | |
| carrier_shipment_id, tracking_number, service_level, label_url | text | yes | |
| status | text, **no CHECK** | no | 'label_created' |
| created_at, updated_at | timestamptz | no | now() |

- Unique: `shipments_tenant_tracking_key (organization_id, tracking_number) where tracking_number is not null`; `shipments_tenant_order_sequence_key (organization_id, order_id, sequence)`.
- Other indexes: `(order_id, created_at desc)`, `(organization_id, created_at desc, id desc)`, `(organization_id, order_id)`, `(organization_id, status)`.
- Triggers: none. Referenced by `shipment_events` and `shipment_requests` (both cascade).
- RLS: R any of `shipments:read, orders:read`; W any of `shipments:manage, orders:update`.
- Tested: the same tracking number in two businesses is accepted. Twice in one business is refused, **even with a different carrier**.

### 3.2 `shopify_order_imports`: one row per Shopify order

| Column | Type | Null | Default |
| --- | --- | --- | --- |
| id | uuid PK | no | gen_random_uuid() |
| organization_id | uuid → organizations, cascade | no | |
| shopify_order_id | text | no | |
| shopify_order_name, error_code, error_detail | text | yes | |
| status | text, no CHECK | no | |
| order_id | uuid → orders(id), **set null** | yes | |
| payload | jsonb | no | |
| attempts | integer | no | 1 |
| received_at, updated_at | timestamptz | no | now() |
| shopify_status | text, CHECK open / fulfilled / delivered / returned / cancelled | yes | |
| refunded_minor | bigint | no | 0 |
| **tracking_number**, tracking_company | text | yes | |
| pushed_status | text, CHECK fulfilled / delivered / cancelled | yes | |
| pulled_at, pushed_at, facts_checked_at | timestamptz | yes | |
| push_error, financial_status | text | yes | |

- Unique: `(organization_id, shopify_order_id)` only. **Tracking is indexed, not unique**: `shopify_order_imports_tracking_idx (organization_id, tracking_number) where tracking_number is not null`. Tested: two orders may carry the same number.
- Other indexes: `(organization_id, order_id)` partial, `(organization_id, shopify_order_name)`, `(organization_id, status)`, `(organization_id, financial_status)` partial, `(organization_id, received_at)` partial.
- Trigger: `shopify_import_financial_status` before insert.
- RLS: R and W for **any active member**, whatever their role (finding D6).
- Only one number is kept per order. `applyPull` takes the first one found and overwrites the old value (`C/integration/integrations/shopify/order-sync.ts:169-186`), so a second parcel's number is lost.

### 3.3 `exceptions`: work items on an order (there is no `order_exceptions` table)

| Column | Type | Null | Default |
| --- | --- | --- | --- |
| id | uuid PK | no | gen_random_uuid() |
| organization_id | uuid → organizations, cascade | no | |
| order_id | uuid → orders(id), cascade | **no** | |
| reason_code | text, no CHECK | no | |
| status | text, no CHECK | no | 'open' |
| metadata | jsonb | yes | |
| owner_id | uuid → users, set null | yes | |
| due_at | timestamptz | **no** | none |
| resolution | text, free words | yes | |
| overdue_notified_at | timestamptz | yes | |
| created_at | timestamptz | no | now() |

- Indexes: `(organization_id, status, due_at)`, `(organization_id, order_id)`, `(organization_id, status)`. **No unique rule**: two open copies of the same problem are possible. Triggers: none.
- RLS: R any of `orders:read, inventory:read`; W any of `orders:create, orders:update, orders:cancel, shipments:manage, inventory:adjust, inventory:receive, payments:record`.
- Nothing records who resolved a row, or when, on the row itself. The routes write the audit log (`C/sales/orders/exception-routes.ts:83,109`). The automatic close inside `updateStatus` does not (`C/sales/orders/pg-store.ts:686-692`).

### 3.4 Bosta connection and sync state

`bosta_connections` (one row per business):

| Column | Type | Null | Default |
| --- | --- | --- | --- |
| id | uuid PK | no | gen_random_uuid() |
| organization_id | uuid → organizations, cascade; **unique** | no | |
| api_key, webhook_secret | text, sealed by the app before saving | no | |
| active | boolean | no | true |
| last_synced_at | timestamptz | yes | |
| last_sync_error | text | yes | |
| history_page | integer | no | 1 |
| history_done | boolean | no | false |
| created_at, updated_at | timestamptz | no | now() |

- Triggers: none. RLS: **R any member**; W `settings:manage`.
- `history_done` cannot say "stopped early". The code sets it to true when a page only repeats (`C/integration/integrations/bosta/service.ts`, `syncUnlocked`: `!pageBringsNew(...)` → `historyComplete = true`). That is how live came to claim a complete history after 50 deliveries.

`sync_runs` (one row per full or targeted sync): `trigger` CHECK manual / scheduled / change / startup; `status` CHECK running / success / partial / failed / interrupted; `steps` jsonb; `error`. Members may only read (`orders:read`); the server writes. Limit: the separate 10-minute Bosta timer (`apps/api/src/wiring.ts:727-730`) calls `bosta.sync` directly and **leaves no `sync_runs` row**.

`integration_inbox` (incoming webhooks): unique `(organization_id, provider, delivery_id)`; provider CHECK shopify / bosta; status CHECK received / processing / processed / failed / dead; attempts, next attempt, last error. R and U need `settings:manage`; members cannot insert or delete. This is the best-built table in this group.

`shipment_events`: index `(organization_id, shipment_id, occurred_at)`, **no unique rule**, no CHECK on status.

### 3.5 Money, returns and stock

| Table | Protected by | Missing |
| --- | --- | --- |
| `payments` | one COD row per order: unique `(organization_id, order_id) where method='cod'`; status derived by `trg_payment_collection_status` | CHECK on status, method, amounts ≥ 0 |
| `settlement_files` | unique `(organization_id, file_hash)` (new in 20261229000100) | |
| `settlement_lines` | FK to file, cascade | **FK on `order_id`**; index on `tracking_number` |
| `returns` | nothing beyond the PK and business FK | **FK on `order_id`**, `exchange_variant_id`, `exchange_location_id`; status CHECK; one `disposition` for the whole return |
| `return_lines` | FK to the return | **FK on `order_line_id`**; quantity > 0 |
| `refunds` | FK to return and users | **FK on `order_id`**; amount > 0 |
| `stock_movements` | FK to variant and location (restrict) | CHECK on bucket and reason; protection against booking one return twice |
| `stock_balances` | unique `(variant_id, location_id, bucket)` | |
| `orders` | unique number, external id and idempotency key per business | status CHECK; amounts have no CHECK |
| `order_events` | CHECK on `source` | status CHECK; protection against edit and delete |

## 4. Ideas stored in two places

| Fact | Where | Which one wins |
| --- | --- | --- |
| Tracking number | `shipments` (confirmed) and `shopify_order_imports` (what Shopify said) | `shipments`. The Shopify number is a claim. Settlement matching already uses it as second choice (`C/finance/settlements/service.ts:572-606`), so it already affects money matching. |
| Shopify order id | `orders.external_order_id`, `shopify_order_imports.shopify_order_id` | the import row |
| Refused or returned goods | order status `returned_to_sender`; table `returns` | They mean different things: the parcel came back, and the goods were inspected. Keep both and link them. |
| History | `order_events` (order timeline), `audit_log` (who did what), `shipment_events` (courier facts) | Keep. Do not add a fourth. |
| Problems | `exceptions` (needs work), `alerts` (notice), `dlq_entries` and `integration_inbox` status dead (technical) | Keep |

**Status words are spelled differently per table** (CONFIRMED, P2). A delivered-or-returned parcel is `delivered / returned_to_sender` on orders and shipments, `delivered / returned` on imports, and `45 / 46 / 60` in Bosta's codes. Failed delivery is `delivery_exception` on shipments and has no order status. The mapping lives in one place (`C/integration/integrations/bosta/status.ts`), which is right. But 41 status-like text columns have no CHECK. Tested: `orders.status = 'banana'` is accepted.

## 5. Findings, ranked

| # | Level | Finding | Evidence | Fix |
| --- | --- | --- | --- | --- |
| D1 | **P0** security | `queue_shopify_write` can be run by everyone, including Supabase's public `anon` role. It is `security definer` and does not check the caller. | CONFIRMED in the migrated schema: `set role anon; select queue_shopify_write(...)` stored a pending row. For kind `stock`, the sender uses `delta` and `location_id` from that row (`C/integration/integrations/shopify/pending-writes.ts:203-231`), so the store's stock would change. For kind `order` it only re-sends SATURN's own status. **UNKNOWN on live:** whether the REST API is on and who holds the public key. The caller also needs the business, variant and location ids. | Revoke from public, anon and authenticated. **This release.** |
| D2 | **P1** money | Between migration 20261229000100 and the new deploy, the old app's "mark collected" is silently turned into `pending`. | CONFIRMED by test, and the old code does this (ERP-p0 `C/finance/settlements/service.ts:266`). Live has no settlement files, so the risk is low if nobody imports one in that window. | Release order in section 6. |
| D3 | **P1** integrity | `history_done` cannot tell "complete" from "stopped". | CONFIRMED, 3.4 | `history_status` and a page fingerprint. **This release.** |
| D4 | **P1** integrity | Nothing says why a shipment was tied to its order. A phone-only match looks the same as an exact one, and it can move the order to delivered. | CONFIRMED: no column; `orderForReceiver` in `bosta/service.ts` | `shipments.link_method`, with the evidence in `order_events.metadata`. **This release.** |
| D5 | **P1** integrity | Returns, return lines, refunds and settlement lines can name an order that does not exist. A refund can be negative. | CONFIRMED by test | Foreign keys `not valid`, then validate. Next release, after the live check. |
| D6 | **P1** isolation | 85 foreign keys between business tables check only the id, not the business. The owner of business A could save a shipment pointing at an order of business B. | CONFIRMED by test as `ops_app`. They still could not *read* B's order. It needs the other order's id and a route that does not check it first. The manufacturing tables already use the safe two-column form. | Two-column keys, starting with shipments, payments, order_events, order_lines, returns. Later release. |
| D7 | **P1** money | A statement line saved without an order never finds one later, even after its shipment is linked. | CONFIRMED: `order_id` is written once, at import (`settlements/service.ts:522-532`); no update of it was found | Re-match lines by tracking when a shipment is linked, then recompute. No schema change. Not urgent while there are no statements. |
| D8 | **P1** returns | One `disposition` covers a whole return, so the owner's split (some sellable, some damaged) cannot be stored. All dispositions except `discard` add to sellable stock. | CONFIRMED: `C/fulfillment/returns/service.ts:598-640` | Table `return_line_outcomes` (section 8), plus the code fix |
| D9 | P2 | Any member, even a viewer, passes RLS to change `shopify_order_imports`, `shopify_product_links`, `shopify_variant_links`, `shopify_product_syncs`, `outbox_events`, `webhook_deliveries`, `alerts` and others. The API routes are then the only guard. | CONFIRMED in the policies | Narrow the write rules table by table |
| D10 | P2 | Any member may read `bosta_connections`, including the sealed key and secret. `provider_connections` already asks for `settings:manage`. | CONFIRMED | Align. First check the screens that read "is Bosta connected". |
| D11 | P2 | Courier events can be recorded twice. Manual tracking (`trackOrder`) does not take the lock that sync and webhooks take. | CONFIRMED no unique rule; double write LIKELY, not reproduced | Take the lock in `trackOrder`; add a unique index after checking live for duplicates |
| D12 | P2 | No CHECK on 41 status-like columns, or on the main quantities and amounts. | CONFIRMED | `not valid` CHECKs, then validate |
| D13 | P2 | `order_events` and `stock_movements` can be edited and deleted by `ops_app`. | CONFIRMED | Remove delete rights first. The date repair in `order-sync.ts` updates `order_events`, so keep update for now. |
| D14 | P3 | 11 redundant indexes, e.g. `orders_tenant_status_idx`, `shipments_tenant_order_idx`, `stock_movements_tenant_variant_idx`. | CONFIRMED | Drop after reading live usage numbers |
| D15 | P3 | Many foreign keys have no index. Those worth adding: `orders.address_id`, `tickets.order_id`, `refunds.return_id`. | CONFIRMED | Add when touching those tables. At 7,000 orders the cost is small. |

The brief asked about unsafe triggers. Two matter for this release:

- **A person's status change on an imported order is sent to Shopify** (`trg_queue_order_status`). Tested: an event with `actor_type='user'` queues a write; `system` with source `carrier` does not. So if reviewing a historical order marks it delivered *as the person*, the **real store is changed**. Record the reviewer in the audit log and the exception, and write the status as a courier fact, unless the owner wants Shopify updated.
- `trg_payment_follows_total` runs on every total change and is correctly narrow.

## 6. Pending migrations on the live database

Live main (`12933ba301`) ends at `20261222000200`. **Five files are pending, not four**: `20261222000300` as well. `20261228000400` exists only in ERP-qa and makes six.

| File | Strongest lock | Time in simulation | Risk |
| --- | --- | --- | --- |
| 20261222000300 shop currency | `shopify_connections` exclusive | < 3 ms | Low. One small table. No lock timeout. |
| 20261228000100 lead rotation | none | < 2 ms | None. Adds a function. |
| 20261228000200 payment follows total | `orders` blocks writers | < 3 ms | Low, but **no lock timeout**: behind a long import it waits, and new order writes queue behind it. |
| 20261228000300 repair amounts | row locks on `payments` | 45 ms for 4,767 rows | Low technically. It **changes money figures**, with no old values kept. |
| 20261228000400 release stock (ERP-qa) | none | not timed; applied cleanly | None. Rights are set correctly. |
| 20261229000100 COD partial collection | `payments` fully locked, to the end of the file | about 10 ms | Low. It has a 5 s lock timeout and stops if a statement was imported twice. |

These are local times on made-up data. Expect network delay on live, not a different order of magnitude.

**Risks and what to do**

1. **Wrong amounts come back after the repair.** The old app keeps saving payments without discount and shipping until the new one is running. The runner will not run the repair twice. Run this once after the deploy; it changes nothing when all is right:

```sql
update payments p
   set amount_minor = o.total_minor, updated_at = now()
  from orders o
 where o.id = p.order_id and o.organization_id = p.organization_id
   and p.status in ('pending', 'pending_collection')
   and p.amount_minor is distinct from o.total_minor
   and not exists (select 1 from payments other
                    where other.organization_id = p.organization_id
                      and other.order_id = p.order_id and other.id <> p.id)
   and not exists (select 1 from settlement_lines sl
                    where sl.organization_id = p.organization_id and sl.order_id = p.order_id);
```

2. **Keep the old values.** Before 20261228000300, export `id, order_id, amount_minor, status` of the rows it will change. There is no other way back.
3. **Do not import a courier statement** between the migration and the end of the deploy (D2).
4. **Each file commits alone.** If the last one stops, the earlier ones stay. All the files work with the old app apart from points 1 and 3, so stopping in the middle is safe.
5. **Going back to the old app after 20261229000100:** roll back the code and keep the schema. The old app then saves statement lines but no longer marks payments collected, so import no statements until the new code is back. The steps, and the full schema rollback if ever needed, are in `docs/engineering/p0-cod-partial-collection/IMPLEMENTATION_REPORT.md` (Rollback).
6. **Run when no sync is running**, and use `PGOPTIONS='-c lock_timeout=5s'` so the files without their own timeout give up instead of queueing. HYPOTHESIS: Supabase's session pooler passes this option through. Check first with `show lock_timeout`.
7. Nothing applies migrations by itself on deploy. It is a manual step (`docs/hosting.md:274`). The runner takes no lock, so only one person should run it.

## 7. Schema change for this release (tested)

### What existing tables already cover

| Need | Use | New schema? |
| --- | --- | --- |
| Unconfirmed link for the 70 orders | Not stored. It is "import has a tracking number and the order has no shipment". Existing indexes answer this in 0.1 ms on 6,795 orders. | No |
| Bosta delivery that *might* belong to an order | An `exceptions` row, reason `SHIPMENT_LINK_REVIEW`, with number, evidence and candidates in `metadata` | One unique index |
| Bosta delivery that fits **no** order | Cannot be an exception (`order_id` is required). Count it in the sync result; the deliveries screen already lists it. | Not now. A staging table only if the owner wants to work through that list. |
| Sync state | Three columns on `bosta_connections`. `sync_runs` misses the timer's runs, and it has no place for the page position. | Yes |
| Review outcome | `exceptions`, reason `DELIVERY_REVIEW` | Three nullable columns |
| How a match was made | `shipments.link_method` for the rule; details in `order_events.metadata`; the person in `audit_log` | One nullable column |

**Do not store unconfirmed links in `shipments` with a "confirmed = false" flag.** About 30 places in the code read that table with no such filter (settlements, KPIs, delivery analytics, "to ship", customer messages). They would treat a guess as a parcel. A wrong guess would also block the right order, because the tracking number is unique.

### The SQL

Suggested file: `20261229000200_delivery_links_and_sync_state.sql`.

```sql
set local lock_timeout = '5s';
revoke execute on function queue_shopify_write(uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;
alter table shipments add column if not exists link_method text;
alter table shipments drop constraint if exists shipments_link_method_check;
alter table shipments add constraint shipments_link_method_check
  check (link_method is null or link_method in ('created','shopify_tracking','reference','phone_only','phone_and_amount','manual'));
alter table bosta_connections
  add column if not exists history_status text not null default 'not_started',
  add column if not exists history_fingerprint text,
  add column if not exists history_checked_at timestamptz;
alter table bosta_connections drop constraint if exists bosta_connections_history_status_check;
alter table bosta_connections add constraint bosta_connections_history_status_check
  check (history_status in ('not_started','running','partial','complete','failed'));
update bosta_connections set history_status = 'partial' 
 where history_status = 'not_started' and (history_done or history_page > 1);
alter table exceptions
  add column if not exists outcome text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references users(id) on delete set null;
create unique index if not exists exceptions_one_open_delivery_review
  on exceptions (organization_id, order_id, reason_code)
  where status = 'open' and reason_code in ('DELIVERY_REVIEW','SHIPMENT_LINK_REVIEW');
```

Tested on the 6,795-order copy:

- It applied in under 10 ms in total, and a second run changed nothing.
- `anon` is refused afterwards, and a person's edit still reaches the Shopify queue.
- 71 review rows were inserted; repeating the insert added 0.
- The old app's columns are untouched, and a row with `history_done = true` becomes `partial`.

| Topic | Answer |
| --- | --- |
| RLS | No change. New columns follow each table's existing policies. |
| Grants | Only narrower (the revoke). `ops_app` keeps its rights. The trigger functions run as the owner and still work. |
| Locks | Short full locks on `shipments`, `bosta_connections` and `exceptions`; a short write block on `users` for the foreign key. Gives up after 5 s and changes nothing. |
| Old app after this migration | Works. Every column is nullable or has a default. |
| New app before this migration | Would fail. Migrate first. |
| Dependencies | None on the other pending files. Name order puts it after them. |

### Rules the code must follow

1. Keep writing `history_done = (history_status = 'complete')`. The scheduler (`C/integration/sync/sync-service.ts:505`) and the health page still read it. While it stays false, the scheduler keeps asking for more history, so `partial` must not cause an endless quick loop.
2. A repeated page gives `partial`, never `complete`. `history_fingerprint` is a hash of the page's tracking numbers, so the next run can see that the paging is still stuck.
3. A crash leaves `running` behind. Trust it only while the business's sync lock is held (`isSyncLockHeld` in `C/integration/sync/tenant-lock.ts`); otherwise show it as `partial`.
4. Set `due_at` well ahead for the historical reviews. The default is 24 hours, so 71 rows would all count as overdue the next day.
5. Use the full index condition in `on conflict (organization_id, order_id, reason_code) where status = 'open' and reason_code in ('DELIVERY_REVIEW','SHIPMENT_LINK_REVIEW') do nothing`.
6. When a person rejects a suggestion, keep it: `outcome = 'link_rejected'` with the number in `metadata`. The matcher must check this, or the next sync will suggest it again.
7. If a Shopify tracking number is on two orders, open a review. Do not pick one.
8. `link_method` null means "linked before this was recorded". Do not guess it for the 49 existing shipments.

### Rollback

This gave back the same schema as before, apart from the revoke, which should stay. It deletes the recorded outcomes and link methods, so export them first if any exist.

```sql
set local lock_timeout = '5s';
drop index if exists exceptions_one_open_delivery_review;
alter table exceptions drop column if exists outcome, drop column if exists resolved_at, drop column if exists resolved_by;
alter table bosta_connections drop column if exists history_status, drop column if exists history_fingerprint, drop column if exists history_checked_at;
alter table shipments drop column if exists link_method;
```

## 8. Later releases (drafts, applied and tested on the made-up data only)

Order: run the checks in section 9, clean up what they find **with the owner's decision**, add the rules as `not valid`, then `validate constraint` in a separate file. Validating does not block normal reads and writes.

```sql
-- L1. Orphans can no longer be written. Existing rows are not checked yet.
alter table returns add constraint returns_order_fk
  foreign key (order_id) references orders(id) not valid;
alter table refunds add constraint refunds_order_fk
  foreign key (order_id) references orders(id) not valid;
alter table return_lines add constraint return_lines_order_line_fk
  foreign key (order_line_id) references order_lines(id) not valid;
alter table settlement_lines add constraint settlement_lines_order_fk
  foreign key (order_id) references orders(id) not valid;
-- L2. Status words
alter table orders add constraint orders_status_check check (status in
  ('pending','validated','on_hold','confirmed','allocated','label_created','shipped',
   'out_for_delivery','delivered','returned_to_sender','cancelled','closed')) not valid;
alter table shipments add constraint shipments_status_check check (status in
  ('label_created','handed_to_carrier','carrier_accepted','in_transit','arrived_hub','out_for_delivery',
   'delivered','delivery_exception','returned_to_sender','lost_claim_required','cancelled')) not valid;
-- L3. What happened to each returned piece (owner's rule: quantities can be split)
create unique index if not exists return_lines_id_org_key on return_lines (id, organization_id);
create table if not exists return_line_outcomes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  return_line_id uuid not null,
  outcome text not null check (outcome in ('sellable','damaged','needs_repair','rejected')),
  quantity integer not null check (quantity > 0),
  stock_movement_id uuid references stock_movements(id),
  decided_by uuid references users(id) on delete set null,
  note text,
  created_at timestamptz not null default now(),
  foreign key (return_line_id, organization_id) references return_lines(id, organization_id) on delete cascade,
  unique (return_line_id, outcome)
);
alter table return_line_outcomes enable row level security;
create policy return_line_outcomes_read on return_line_outcomes for select
  using (organization_id = any ((select app_perm_orgs('orders:read'))::uuid[]));
create policy return_line_outcomes_insert on return_line_outcomes for insert
  with check (organization_id = any ((select app_perm_orgs('inventory:receive'))::uuid[]));
create policy return_line_outcomes_update on return_line_outcomes for update
  using (organization_id = any ((select app_perm_orgs('inventory:receive'))::uuid[]))
  with check (organization_id = any ((select app_perm_orgs('inventory:receive'))::uuid[]));
-- The runner's default privileges give ops_app all four rights; keep decisions undeletable.
revoke delete on return_line_outcomes from ops_app;
```

- Deleting a whole business still works with these keys (tested with a return in place).
- `outcome` is the owner's list: sellable, damaged, needs repair, rejected. Only `sellable` may create an `on_hand` movement. The sum of outcomes must not exceed the line's quantity; the service must check that under a row lock.
- `returns.disposition` stays for old rows. New code stops writing it.
- After that: two-column business keys (D6), narrower write policies (D9, D10), a unique rule on courier events (D11), index clean-up (D14).

| Step | Needs first | Old app still works? |
| --- | --- | --- |
| Five or six pending migrations | export of old amounts | Yes, except D2 and wrong new amounts until deploy |
| `20261229000200` | nothing | Yes |
| Deploy, then the amount repair | both above | n/a |
| Foreign keys and CHECKs `not valid` | section 9 checks | Yes, unless it writes a word outside the lists |
| Validate | clean data | Yes |
| `return_line_outcomes` | returns code | Yes |

## 9. Read-only checks to run on live

```sql
-- D1: who can run the function (expect false after the release)
select has_function_privilege('anon', 'queue_shopify_write(uuid,text,uuid,jsonb,uuid)', 'execute');
-- D1: signs of misuse. Every real entry should name a person.
select kind, status, count(*) from shopify_pending_writes where requested_by is null group by 1, 2;
-- Drift: compare with the files in the repository
select name, sha256 from operix_meta.applied_migrations order by name;
-- Same Shopify tracking number on two orders
select tracking_number, count(*) from shopify_order_imports
 where tracking_number is not null group by organization_id, tracking_number having count(*) > 1;
-- Orphans
select count(*) from returns r where not exists (select 1 from orders o where o.id = r.order_id);
select count(*) from refunds r where not exists (select 1 from orders o where o.id = r.order_id);
select count(*) from return_lines l where not exists (select 1 from order_lines o where o.id = l.order_line_id);
select count(*) from settlement_lines s where s.order_id is not null
   and not exists (select 1 from orders o where o.id = s.order_id);
-- Links that cross businesses
select count(*) from shipments s join orders o on o.id = s.order_id where o.organization_id <> s.organization_id;
select count(*) from payments p join orders o on o.id = p.order_id where o.organization_id <> p.organization_id;
-- Status words in use
select 'orders' t, status, count(*) from orders group by 2
union all select 'shipments', status, count(*) from shipments group by 2
union all select 'payments', status, count(*) from payments group by 2;
-- What the amount repair will change
select count(*), sum(o.total_minor - p.amount_minor) from payments p join orders o on o.id = p.order_id
 where p.status in ('pending', 'pending_collection') and p.amount_minor <> o.total_minor;
```

Also look in the Supabase dashboard: is the Data API on, and is `public` an exposed schema?

**Schema drift.** The runner stops if an applied file was edited, which is good. It does not notice changes made by hand in the dashboard. Comparing `pg_dump -s` of live with a fresh build is the only full check.

## 10. Tests to add

1. Catalog test: no `security definer` function in `public` can be run by `public`, `anon` or `authenticated`. The default-privileges line in `M/20261119000200_operix_rbac.sql:603` does not achieve this: revoking per schema cannot remove PostgreSQL's built-in right for everyone, so each new function needs its own `revoke`.
2. Migration test for `20261229000200`: apply twice, `history_done = true` becomes `partial`, `anon` refused, a person's edit still queued.
3. A repeated Bosta page ends as `partial`, with `history_done` false.
4. Two passes over the same orders create one open review each. A rejected link is not suggested again.
5. Reviewing a historical order leaves `shopify_pending_writes` unchanged.
6. A Shopify tracking number on two orders opens a review and creates no shipment.
7. Catalog test: every table with `organization_id` has RLS on and at least one policy.

## 11. Not checked

- The live database, its data, its PostgreSQL version, or whether its schema matches the files.
- Whether Supabase's REST API is on, and who holds the public key.
- Every API route for D6: whether each one checks that a given id belongs to the business.
- Behaviour under real concurrent load. Lock types were read from the catalog; waiting was reasoned, not measured.
- Index usage on live, so D14 and D15 come from structure only.
- The manufacturing tables beyond the general catalog checks.
