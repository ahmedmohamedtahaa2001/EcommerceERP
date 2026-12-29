# Operations-integrity release: approval package

2026-12-29. Branch `release/operations-integrity`. **Nothing is pushed, migrated or deployed.** This document asks for approval; it is not one.

| | |
| --- | --- |
| Live now | `main` at `12933ba301`, 45 migrations, last `20261222000200` |
| Code to release | `12933ba301..ea6759c1fd` (31 commits, 301 files). Later commits on the branch change documents only |
| Database | 45 → 55 migrations |

| Stage | State |
| --- | --- |
| Implemented and tested locally | Yes |
| Independently reviewed | Yes, see [Review](#review) |
| Tested on a preview | No: there is no preview environment |
| Migrated, deployed, verified in production | No |

## The blockers of the hold

| Blocker | Now |
| --- | --- |
| Two Bosta parcels for one order | One open request per order, enforced by the database. An unclear answer from Bosta **stops** the order; nothing is sent again on a timer. A person links the parcel or states that none exists, and SATURN asks Bosta first. Details: [Bosta create guarantees](../integrations/BOSTA_CREATE_GUARANTEES.md) |
| Migrations and their effect on money | Audited: [audit](MIGRATION_AUDIT.md), [impact](MIGRATION_IMPACT_REPORT.md). The amount repair keeps every old value and skips the 71 orders |
| Shopify refunds counted twice | Counted once in order profit |
| COD and Bosta fees in statements | Unknown until Bosta explains a real file. Imports are **refused by the database**; there is no switch to allow them |

## Checks on `ea6759c1fd`

| Check | Result |
| --- | --- |
| API and package tests, with a database | 1,921 passed, 0 failed, 3 skipped |
| Console tests | 385 passed |
| Lint, typecheck, build | Clean |
| Upgrade 45 → 55 with 7,000 made-up orders | About 0.3 s; schema identical to a fresh database |
| Rollback of all ten | Every payment restored; back to 45 |

Checked on earlier commits of the same branch, not repeated on the last one:

| Check | Result |
| --- | --- |
| Browser, stand-in for Bosta | 8 role passes × 10 pages (Arabic and English, 1440 and 390 px) and 4 parcel workflows: no errors. On `ff6da97dfc`, one small fix earlier |
| **Live** code on the migrated database | 1,495 passed, 9 skipped, 3 failed, all three expected: two import a statement (now refused), one marks COD collected without cash (now refused). So the old code can run during the deploy |
| Backup and restore | Every row and permission identical. Between two plain PostgreSQL databases, **not** Supabase |

## Before and after

Made-up data, 7,000 orders:

| Check | Result |
| --- | --- |
| Projected totals (block 4) against the real ones (block 9) | Equal in all 9 groups |
| Six integrity checks (block 8) | All 0 |
| Amounts changed / deliberately left alone | 2,963 / 537 |

## Production impact

Only from read-only queries approved earlier. **No live query was run for this package.**

| Fact | Meaning |
| --- | --- |
| 6,682 COD payments in je-x, all `pending` | At most 6,611 get a new amount due (all but the 71) |
| An earlier note says 97% of payments were the items' sum, not the order total | LIKELY about 6,500 change. **The sum in EGP is unknown** |
| 0 COD payments marked collected | The part-paid migration should change 0 rows |
| 71 orders shipped without a shipment, 74,715 EGP open | 0 changes |

Blocks 1 to 7 and 10 of [the queries](production-impact-queries.sql) give the exact numbers. **They are the first step, and the release should not be approved before they are read.**

What people will notice:

- "With the courier" falls to about 0, and "Marked shipped, not confirmed" shows about 74,715 EGP. No money moved; the old number had no proof.
- Problems gets about 71 new items, one per order.
- Dashboard money is hidden from everyone but the owner and finance.
- Bosta history says "partial": Bosta repeats its newest 50 deliveries.

## Migrations

| # | File | Changes existing rows |
| --- | --- | --- |
| 1 | `20261222000300_shopify_shop_currency.sql` | No |
| 2 | `20261228000100_lead_rotation.sql` | No |
| 3 | `20261228000200_payment_follows_order_total.sql` | Not at once |
| 4 | `20261228000300_repair_payment_amounts.sql` | **Yes: the amount due of open payments** |
| 5 | `20261228000400_release_order_stock.sql` | No |
| 6 | `20261229000100_cod_partial_collection.sql` | COD marked collected or on a statement (0 expected) |
| 7 | `20261229000200_delivery_evidence.sql` | Bosta history is read again |
| 8 | `20261229000300_return_inspections.sql` | No |
| 9 | `20261230000100_bosta_create_claims.sql` | Old parcel requests get their order |
| 10 | `20261230000200_block_statement_imports.sql` | No |

## Deployment sequence

Each step marked ● needs the owner's approval. Run everything from `ERP-ops/saturn` on this branch; the main folder is on another branch. The database address is Supabase's **session pooler, port 5432**.

1. ● **Read only.** Run blocks 1 to 7 and 10, the three checks in the [scope review](RELEASE_SCOPE_REVIEW.md#deploy-together) (waiting edits, overdue reservations, API keys), and:
   ```sql
   show server_version;
   select status, count(*) from shipment_requests group by 1;
   ```
   Stop if any `ok` in block 1 is false. Read every order in blocks 6 and 10.
2. Confirm by hand: Bosta's own Shopify app does not also create parcels; `je-x` is not in `SHOPIFY_WRITE_SHOPS`; no automation messages customers on "delivered"; nobody imports a statement.
3. ● **Backup** (below).
4. ● **Snapshot,** with `psql` (the Supabase SQL editor cannot run this file). It **writes** four small copies without names or phones:
   `psql "$DATABASE_URL" -f docs/releases/rollback/00_pre_migration_snapshot.sql`
5. **Read only:** run block 4 **again** and keep it. The store is live, so the one from step 1 is already old.
6. ● **Migrate:** `DATABASE_SSL=require pnpm db:migrate:operix`. Seven of the files wait at most 5 seconds for a lock and stop cleanly; the amount repair (file 4) can wait longer behind a busy payment. Running the command again continues where it stopped.
7. **Read only:** block 8 must give six zeros. Block 9 must equal the "projected after" of step 5, except for orders that changed in those minutes.
8. ● **Push** the branch to `main` on `neworigin`. Railway deploys it; API and console go together. **Keep steps 6 to 8 minutes apart:** until the new code runs, a new order still gets the items' sum as its amount to collect.
9. **After the deploy:** run `after-deploy-repair.sql`. It lists such orders and changes nothing. If it lists any, ● the same file with `-v write=1` corrects them and keeps the old amounts. Any still listed after that need a person: refunded, shipped without a shipment, or with several payments.
10. Restart the MCP server from the same commit. Give `finance:write` to a key only if it needs it.
11. Run a full sync, with nobody editing products, and verify (below).

## Backup and restore

Supabase's free plan has **no point-in-time recovery**, so the dump is the only way back for data. It holds customer names, phones and addresses.

- **Tools:** this Mac has no `pg_dump` or `psql`. Install the PostgreSQL client, or use the one in Docker. It must not be older than the server (step 1 shows the version).
- **Encryption:** the dump itself is not encrypted. The commands below encrypt it with a password and leave no plain copy.

```sh
set -o pipefail
pg_dump "$DATABASE_URL" --no-owner -n public -n operix_meta -Fc \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -out operix-before-release.dump.enc
openssl enc -d -aes-256-cbc -pbkdf2 -in operix-before-release.dump.enc | pg_restore -l | grep "TABLE DATA public \(orders\|payments\|stock_movements\)"
```

The last line must show the three tables. Before migrating, restore the dump once into an empty local PostgreSQL and compare the row counts of those tables with the live ones. Full steps: [database.md](../database.md).

## Verify after the deploy

| Look at | Expect |
| --- | --- |
| `/healthz`, sign-in, one order, To ship, Returns, Money | Open without errors |
| Health Center | Store currency EGP; last sync succeeded; no edit stuck |
| Block 8 again, after the first sync | Six zeros |
| [`check-71-orders.sql`](check-71-orders.sql) | No lines, until someone links one or Shopify changes one |
| To ship → "Check with Bosta" on one or two orders | An answer; do not link in bulk |

```sql
begin transaction read only;
select count(*) as migrations from operix_meta.applied_migrations;                       -- 55
select status, count(*) from shipment_requests group by 1;                               -- compare with step 1
select reason_code, count(*) from exceptions where status = 'open' group by 1 order by 2 desc;
select status, count(*) from shopify_pending_writes where done_at is null group by 1;    -- should fall
rollback;
```

## When to stop or go back

| Sign | Do |
| --- | --- |
| A migration fails | Nothing of that file was applied; the files before it stay. Do not push. Fix, run again |
| Block 8 is not 0, or block 9 differs and no changed order explains it | **Do not push.** Old code runs on the new database. Find the rows from the snapshot |
| Sign-in, orders or To ship broken for more than 10 minutes after the deploy | Put the previous deployment back in Railway. **Leave the database as it is** |
| Two parcels for one order, or an order changed in Shopify by itself | Stop creating parcels, unlink Bosta, then put the previous deployment back |
| Some payment amounts proven wrong | Correct **those** from the snapshot (below), with approval |
| Data lost or damaged | Restore the dump. Everything since the dump is lost, except what Shopify and Bosta give back |

One wrong amount, put back from the snapshot:

```sql
update payments p set amount_minor = s.amount_minor, updated_at = now()
  from operix_meta.pre_release_payments s
 where s.id = p.id and p.status in ('pending', 'pending_collection')
   and p.order_id in ('<order id>');
```

The files in [`rollback/`](rollback/) are for a **full** undo only: all ten, newest first, after the old code is back, and only with the snapshot of step 4. Undoing file 9 brings the duplicate-parcel risk back.

## Review

Agents that did not write the code reviewed it in rounds. Rounds 4 and 5 answered "fix first"; the fixes were made and reviewed again. The last round, on `03bc1a4e81`, answered **ship**, with three smaller findings.

A separate check of those fixes and of this document answered **fix first**: an unclear Bosta answer about a number still counted as "no parcel", and several release-day steps here were wrong. Both are corrected. A recheck of `ea6759c1fd` and of this document answered **ship**; the small wording points it left are corrected.

## Known limits

**Not tested:** real Bosta, real Shopify, a real statement, the live database.

- Bosta does not document what it does with a repeated reference, nor how soon a new parcel can be found. A parcel linked by hand in the same moment as a send can still leave two; SATURN raises an alarm.
- Statement imports stay blocked until Bosta says whether its COD column is before or after fees. Bank transfers are not recorded, and refunds after collection do not lower the money total.
- Some KPIs add EGP and USD together. Discounts are missing from sales by product and by governorate. The COD-rate alert reads the wrong figure.
- Viewer and finance roles can read phone numbers; support can cancel orders. Both are so on live today and are the owner's choice.
- If a store's Shopify total changes for one of the 71 orders, its open amount follows.
- Returned goods waiting for inspection lower the sellable number. Receiving a purchase order is not all-or-nothing.
- Stock behind a product that Shopify refuses waits without its own alert. A number ruled out for an order never comes back by itself.
- "Send to customer" in support only saves the reply. Only the first Shopify tracking number is kept. The unmatched list stops at 500. Bulk parcel errors are in English only.
- Hand-made reservations past their time are released within a minute of the deploy.
