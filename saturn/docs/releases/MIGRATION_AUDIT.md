# Migration audit: the 10 files 45 → 55

2026-12-29. Checked on local copies only. **Production was not read**, so every production count is UNKNOWN until the owner approves running [`production-impact-queries.sql`](production-impact-queries.sql) (read-only).
CONFIRMED = run here. LIKELY = follows from the code. UNKNOWN = needs production or a person.

The last two files were still uncommitted when audited: `20261230000100` (sha256 `59662be0…`) and `20261230000200` (`e657ff7f…`). Audit again if they change.

## Verdict

- **The arithmetic is right.** CONFIRMED on 14,040 made-up orders and 15,120 payments: collected equals the statement lines, due = collected + outstanding (or over-collected), and no statement line, order or prepaid cash fact changed.
- **The amount repair (`20261228000300`) should be changed before release.** It keeps no old values, and it overwrites the due of refunded orders. The change is below and was tested.
- **Every rollback works**, if the snapshot is taken first. Without it, two of the ten cannot be undone (`20261228000300`, `20261229000100`).

## Findings

| # | Severity | What | Evidence | Smallest fix |
| --- | --- | --- | --- | --- |
| 1 | **P0** | The amount repair overwrites amounts and records nothing. Nobody could later say what a payment was | 480 amounts changed, 0 audit rows for them. CONFIRMED | Write one `audit_log` row per change ([proposed file](#proposed-20261228000300)) |
| 2 | **P1** | The repair lowers the due of orders refunded in Shopify. A refund means the customer had paid; the courier still owes the full cash | 96 refunded rows lowered, 48 of them to 0. CONFIRMED | Same file: skip orders with `refunded_minor > 0` |
| 3 | **P1** | The amount trigger does the same later. 1,241 due, 744.60 collected, 496.40 open; a 50% refund makes it "collected", 0 open | CONFIRMED, before and after `20261229000100` | Add one condition to the trigger function in `20261229000100` ([below](#proposed-trigger-condition)). This is a meaning the owner should agree to |
| 4 | Closed by `20261230000200` | With only the first 8 files, **old** code that imports a statement saves the lines but the payment stays `pending`, collected 0. Importing the file again is refused as a duplicate, so it never corrects itself. `MIGRATION_IMPACT_REPORT.md` says the opposite (that old code can still mark it collected) | CONFIRMED by running the old statements | Now the import is refused whole. Correct the old report. Matters again only if `20261230000200` is rolled back |
| 5 | P2 | A payment that was `collected` without enough cash is reopened **after** the repair ran, so its wrong amount stays | 120 rows. CONFIRMED. None expected live: no COD was ever marked collected (earlier read, not repeated) | Block 8, last number; repair by hand if above 0 |
| 6 | P2 | Payments that become collected get the migration's date, and only reopened ones are audited | 792 rows dated today. CONFIRMED. None expected live: no statement files (earlier read) | The snapshot keeps the old state |
| 7 | P3 | `20261222000300` and `20261228000200` have no `lock_timeout`. Behind a long transaction they wait, and new writes queue behind them | From the files; not timed | Add `set local lock_timeout = '5s';`, or run when block 1 shows no long transaction |
| 9 | P2 | An old unclear parcel request keeps an order blocked even when a **newer** request got an answer. Nothing closes it but a person or a found parcel | 20 such orders in the test data. CONFIRMED in SQL; the block itself is read from the code | Settle the orders of block 10 first. Or close them in the file: owner's choice |
| 10 | P2 | Undoing `20261230000100` brings back the duplicate-parcel risk: old code sends an unclear request again after 30 minutes | Read in live `create-guard.ts` | Stop parcel creation in SATURN first (written in the file) |
| 11 | P3 | The statement block is on new files only. Someone with direct SQL could still add lines to an old file | CONFIRMED. No old files expected live | None needed now |
| 8 | P3 | Neither the repair nor the trigger compares currencies | A USD payment took an EGP total. CONFIRMED. LIKELY absent live: the app saves both from the same line | In the proposed file for the repair |

## The ten files, in order

Each file runs in its own transaction and is recorded in `operix_meta.applied_migrations`. A failure undoes that file only; the files before it stay. Locks are held until the file ends. All ten took under 0.5 s on the filled copy.

### 1. `20261222000300_shopify_shop_currency.sql`
- **Does:** adds `shopify_connections.shop_currency` and `shop_currency_seen_at` (empty); a check for three capital letters; function `app_store_currency`, callable by `ops_app` only.
- **Rows changed:** none. **Lock:** ACCESS EXCLUSIVE on `shopify_connections` (a tiny table).
- **Needed by:** price pushes to Shopify, business currency. Until a sync fills it, **no price is pushed**.

### 2. `20261228000100_lead_rotation.sql`
- **Does:** adds function `app_next_lead_agent` (new, nothing replaced). When called, it moves `leads.routing.last` in `tenant_settings`.
- **Rows changed:** none. **Lock:** none on tables. **Needed by:** saving a lead.

### 3. `20261228000200_payment_follows_order_total.sql`
- **Does:** adds a function and a trigger on `orders.total_minor`. From then on an open payment takes the new total. Orders with several payments are skipped.
- **Rows changed:** none at once. **Lock:** SHARE ROW EXCLUSIVE on `orders` (writes wait, reads do not).
- **Needed by:** order edits and the Shopify money refresh. It acts for old code too.

### 4. `20261228000300_repair_payment_amounts.sql` (changes money)
- **Does:** one `update`: `amount_minor` = order total, and `updated_at`. Only payments that are `pending` or `pending_collection`, different from the total, alone on their order, with no statement line. **COD and prepaid, every order status.**
- **Rows changed:** block 2. **Lock:** row locks on those payments.
- **Why it exists:** old code saved the sum of the items, without discount and shipping.

### 5. `20261228000400_release_order_stock.sql`
- **Does:** adds function `app_release_order_reservations`. Checked: releases once, a second call releases 0, a person without the right is refused.
- **Rows changed:** none. **Lock:** none on tables. **Needed by:** cancelling an order.

### 6. `20261229000100_cod_partial_collection.sql` (changes money)
1. Locks `settlement_files` and `settlement_lines` against writes; gives up after 5 s.
2. Stops if a file was imported twice; then a unique index on business + file content.
3. Adds `payments.collected_minor` (0).
4. Copies the old state of each `collected` COD payment with too little cash to `audit_log`.
5. Adds a trigger that sets the status from due and collected. Prepaid, failed and returned are not touched.
6. Replaces the amount trigger function of file 3: part-paid follows the total; collected follows it only upwards.
7. Warns how many payments on a statement differ from their order total. Changes none.
8. Fills `collected_minor` from the statement lines, for COD that is `collected` or on a statement; the trigger then corrects status and date.
- **Lock:** ACCESS EXCLUSIVE on `payments` until it ends: all payment screens wait. A reader open for 9 s made it give up cleanly; the second run finished. CONFIRMED.
- **Also stops** if one order's cash is above 21,474,836.47 (`integer out of range`). CONFIRMED; block 1 checks it.

### 7. `20261229000200_delivery_evidence.sql`
- **Does:** takes away the direct right to call `queue_shopify_write` (triggers still use it); adds `shipments.link_method`, `checked_at`; `bosta_connections.history_status`, `history_unsaved`; `shopify_order_imports.tracking_checked_at`, `tracking_check`; `exceptions.outcome`, `resolved_at`, `resolved_by`; three checks; one unique index on open shipment reviews.
- **Rows changed:** each Bosta link whose history was read goes back to page 1, "partial". No order, shipment or payment. Bosta is read again by the next sync.
- **Lock:** ACCESS EXCLUSIVE on those tables, 5 s limit.

### 8. `20261229000300_return_inspections.sql`
- **Does:** adds `returns.kind` (`customer`) and table `return_inspections` with row security: read with `orders:read`, add with `orders:update` or `inventory:receive`, no change or delete.
- **Rows changed:** none rewritten. **Lock:** ACCESS EXCLUSIVE on `returns`; brief write locks on `users`, `locations`, `organizations`.

### 9. `20261230000100_bosta_create_claims.sql`
1. Adds `shipment_requests.order_id`, `unique_reference`, `decided_by`, `decided_at`, and a comment on `status`.
2. Fills `order_id` from the request key.
3. Marks older unclear requests of the same order `superseded`; the newest stays open.
4. Unique index: one open request (`pending` or `unknown`) per order. Plain index on the order.
5. Unique index: one open parcel review per order and reason.
6. Takes writing rights on `shipment_requests` from `anon`, `authenticated` and `ops_app`. Old and new code write it as the server, so both go on.
- **Rows changed:** block 2. Orders with an open request can get no new parcel until a person decides: block 10.
- **Old code after it:** its second request after 30 minutes is refused by the index **before** Bosta is asked. The database part is CONFIRMED; the order of the calls was read. So this file protects even before the deployment.
- **Lock:** ACCESS EXCLUSIVE on `shipment_requests`; writes wait on `orders`, `users`, `exceptions`; 5 s limit.

### 10. `20261230000200_block_statement_imports.sql`
- **Does:** adds table `courier_statement_approvals` (members with `payments:read` may read; nobody can add through the app) and a trigger that refuses every new statement file without an active approval, for every courier and business.
- **Rows changed:** none. **Lock:** writes wait on `settlement_files`, `users`, `organizations`; 5 s limit.
- **Checked:** Bosta and another courier refused; accepted with an approval; a signed-in user cannot add one.
- **Old code after it:** an import fails as a whole and saves nothing.

**Running a file twice:** the runner skips applied files (0 applied on the second run). Each file by hand a second time, in order, changed nothing. One trap: running file 3 **alone** after file 6 puts the older trigger function back.

**Live code on the new database:** live main's own API tests (1,289) were run on both databases. On the old one 1,198 pass and 50 fail; those 50 also fail on the new one, 20 of them only because no Redis was used. On all ten files 8 more do not pass: 1 test and 6 skipped ones need a statement import, which is now blocked on purpose, and 1 writes `collected` by hand without cash, which the new trigger corrects. No other difference. CONFIRMED. The Bosta tests are among the 50, so Bosta on the new database is only read, not run.

## Financial proof

These figures were taken after the first 8 files; files 9 and 10 change no payment, and the projection was checked again after all ten.

Test data: 12 order statuses × COD/prepaid × 5 payment statuses × 13 amount situations × 9 statement situations.

| Check | Wrong rows |
| --- | --- |
| COD `collected_minor` = sum of its statement lines, same currency | 0 of 7,020 |
| Due = collected + outstanding, or over-collected | 0 |
| Status fits due and collected | 0 |
| Amount changed on a failed, returned or collected payment | 0 |
| Amount changed on an order with a statement line or several payments | 0 |
| Statement lines, orders, order lines, shipments, returns changed | 0 |
| Prepaid payment with a cash figure | 0 |
| Projected AFTER totals = real AFTER totals (862 groups) | 0 different, for the file as it is and as proposed |

Cash in another currency stays in the statement lines but is **not** counted as collected. Failed or returned payments with cash keep their status and show the cash. Both are counted by block 7.

## Where the repair could overwrite real history

Code check: no route in live lets a person type a payment amount (`payments/cod-service.ts` is never called). A hand-made amount can only come from direct SQL.

| Record | Why it matters | Detect (blocks 5 and 6) | Advice |
| --- | --- | --- | --- |
| Refunded in Shopify | Total is what is left after the refund, not what the courier took | kind 2, `refunded` | **Skip** (proposed file) |
| New amount zero | Right if all items were removed before shipping; wrong if delivered | kind 3 | Read each |
| Deposit or part prepayment | Neither old nor new amount subtracts the deposit | kind 4, `partially_paid` | Set by hand |
| Paid in Shopify, COD here | May already be paid | kind 4, `paid` | Read each |
| Amount agreed by hand | Matches neither the items now nor the items at import | kind 5 | Must be 0, or read each |
| Prepaid | The amount is a record of a payment, not cash to collect | kind 6 | Compare the sum |
| Delivered, closed, returned | Old orders change in reports | kind 7 | Expected; sum shown |
| Cancelled | Changes a figure nobody will collect | kind 8 | Harmless, audited |

"With courier" cash will move too: the 71 shipped orders are open COD, so any whose amount differs changes. Block 4, `shipped` rows, shows by how much.

## Proposed `20261228000300`

The file is unreleased, so it may be edited. Tested on the filled copy: 384 changed, 384 audited, 96 refunded orders left; undo from the audit rows alone gave back every value.

```sql
with due as (
  select p.id, p.organization_id, p.amount_minor, p.updated_at, p.status, o.total_minor
    from payments p
    join orders o on o.id = p.order_id and o.organization_id = p.organization_id
   where p.status in ('pending', 'pending_collection')
     and p.amount_minor is distinct from o.total_minor
     and p.currency = o.currency
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id)
     and not exists (select 1 from settlement_lines sl
                      where sl.organization_id = p.organization_id and sl.order_id = p.order_id)
     and not exists (select 1 from shopify_order_imports i
                      where i.organization_id = p.organization_id and i.order_id = p.order_id
                        and i.refunded_minor > 0)
     for update of p
), repaired as (
  update payments p set amount_minor = due.total_minor, updated_at = now()
    from due where p.id = due.id
  returning p.id
)
insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
select due.organization_id, 'system', null, 'payment.amount_repaired', 'payment', due.id::text,
       jsonb_build_object('amountMinor', due.amount_minor, 'status', due.status, 'updatedAt', due.updated_at),
       jsonb_build_object('amountMinor', due.total_minor, 'reason', '20261228000300_repair_payment_amounts')
  from due join repaired using (id);
```

Keep it a single statement: `payment-amount.integration.test.ts` reads its row count. That test passed against this version (4 of 4). It can be run again after the deployment, for orders old code saved in between.

### Proposed trigger condition

In `trg_payment_follows_total` of `20261229000100`, before the last `and not exists`:

```sql
     and not (p.method = 'cod' and new.total_minor < p.amount_minor
              and exists (select 1 from shopify_order_imports i
                           where i.organization_id = new.organization_id and i.order_id = new.id
                             and i.refunded_minor > 0))
```

Tested: the refund example keeps 744.60 of 1,241 and stays part-paid; the COD tests give the same results with and without it. Skipping every lower total on delivered orders was tried and breaks 4 tests, so it is not proposed.

## Rollback and recovery

Files: [`rollback/`](rollback/), one per migration. Newest first; each refuses to run out of order and removes its own record. **Old code goes back first.**

CONFIRMED: snapshot, 10 up, 10 down gave back every row in every table, except the added audit entries, which stay on purpose. The structure is the same, except that the direct right to `queue_shopify_write` stays removed (one line in the file puts it back). Rights of `anon` and `authenticated` on `shipment_requests` stay removed too; that shows only on Supabase. Migrating again gave the same result as the first time.

| File | A rollback loses | Needs the snapshot |
| --- | --- | --- |
| `20261230000200` | Approvals. **Statements can be imported again at once** | no |
| `20261230000100` | References sent to Bosta, and who decided. **Duplicate parcels become possible again** | for exact old states; without it, superseded requests become `unknown`, the careful answer |
| `20261229000300` | All inspections and "refused" marks. Export first | no |
| `20261229000200` | Link reasons, check times, review outcomes | only for the Bosta page number |
| `20261229000100` | Collected amounts and part-paid state (lines stay). Part-paid orders become `collected` again, the old mistake | **yes, stops without it** |
| `20261228000400` | nothing | no |
| `20261228000300` | nothing; amounts that changed again are left and counted | **yes**, or the proposed audit rows |
| `20261228000200` | Amounts stop following totals; those already moved stay | no |
| `20261228000100` | nothing | no |
| `20261222000300` | Store currency; a sync reads it again | no |

**Recovery order:** (1) a file fails: nothing of it was applied; fix the cause and run the runner again. (2) Wrong figures after migrating: stop statement imports, compare block 9 with block 4, correct single payments from the snapshot. (3) Old code must return: leave the database as it is; old code runs on it. (4) Rollback files only if (3) is not enough. (5) Backup restore only for real damage: it loses every order since.

## Before running

1. Run blocks 1 to 7 and 10; save the results. Read every order in blocks 6 and 10.
2. Take the backup; note the time.
3. Run [`rollback/00_pre_migration_snapshot.sql`](rollback/00_pre_migration_snapshot.sql). **It writes**: four copies in the private `operix_meta` schema, no names or phones. Drop them when the release is accepted.
4. Migrate. Run blocks 8 and 9; block 9 must equal the "projected after" of block 4.

## Not checked

- Production: counts, totals, its size, its real privileges, long transactions, hand-made schema changes.
- Supabase itself: tests ran on plain PostgreSQL 16 as a superuser.
- Whether any live order is a deposit or a refund.
- The new application code as a whole; other agents run its tests.
- Old code with Redis: 20 of its tests need it and failed the same way before and after.
