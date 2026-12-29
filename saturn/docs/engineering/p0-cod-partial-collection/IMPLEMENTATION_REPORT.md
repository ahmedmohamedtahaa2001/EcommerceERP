# Implementation report: COD partial collection

2026-12-29. Branch `fix/p0-cod-partial-collection`, base `fe7a40be86`. Committed on the local branch only. Not pushed or deployed; no live system used. Paths are under `saturn/`; `C/` = `apps/api/src/contexts/`.

## What changed

| Area | Files | Change |
| --- | --- | --- |
| Schema | `supabase/migrations/20261229000100_cod_partial_collection.sql` | See "Migration" |
| Import | `C/finance/settlements/service.ts` | Strict parser; one transaction under an advisory lock; repeats refused, skipped or counted; ambiguous match = unmatched; result counts; up to 3 attempts on a deadlock (`40P01`) |
| Collected amount | `C/finance/settlements/collections.ts` | `recomputeCollections`: locks payments in id order, then recomputes from the lines; fails if a locked row could not be updated |
| Route | `C/finance/settlements/routes.ts` | `finance:write`; `repeats`; audit entry with counts, the choice, skipped lines and payments before/after (no limit) |
| Shared SQL | `C/finance/payments/collection-sql.ts` | covered / outstanding / open / handed over (delivered, or closed and never refused). Used by finance, analytics, fulfillment, integration. Automation and platform may not import finance, so `playbooks` and `module-analytics` repeat it |
| Consumers | `kpis`, `reports`, `playbooks`, `delivery-analytics`, `module-analytics`, `digest`, `finance`, `dashboard`, `report-library`, `bosta`, `crm`, `scorecards` | As design section 10 |
| Report | `settlements/service.ts` `report()`, `reconcile()` | Reads `collected_minor`; `outstandingMinor`, `overMinor`, `otherCurrencyLines`, over totals; `reconcile()` counts the business currency only, adds `currency`, `remittedMinor: null` |
| Order API | `C/sales/orders/{types,pg-store}.ts` | `payment.collectedMinor`, `payment.collectedAt` |
| Removed | `C/finance/payments/cod-service.ts` | Unused; overwrote the amount due |
| Console | COD page, order details card, `payment-state.ts`, problem messages, dashboard and Money texts | Honest wording (ar + en), outstanding, over-collected, result card with warnings, repeats dialog |
| Docs | `openapi.ts`, `scopes.md`, `kpis.md`, `data-flow.md`, `ddd.md`, `CHANGELOG`, `FEATURES`, `USER_GUIDE`, `NEEDS_FROM_YOU`, root `README.md` | |

## Migration

MD5 `06a75a4391b333a45e86b43b61e8c5a2` (round 1 was `e496bcc0c22e35cc8ea4b40d3bdda9f4`). The SQL of design section 7, plus:

- `set local lock_timeout = '5s'`. `migrate.ts` wraps each file in `begin` / `commit`, so it applies to this file only. On a timeout nothing is changed; run it again.
- `trg_payment_follows_total()`: pending and partial payments follow the order total both ways; a collected COD payment follows it only upwards.
- A warning with the number of COD payments that have statement lines and a due different from the order total. It changes none of them. `migrate.ts` does not print database warnings, so use the query in release step 3.

### Rollback

Normally roll back the code only and keep the schema. Old code then saves statement lines but no longer moves payments; run release step 5 when the new code returns.

To remove the schema too, first go back to the old code and stop statement imports, because this brings the bug back. Then run all of it:

```sql
begin;
set local lock_timeout = '5s';

drop trigger if exists trg_payment_collection_status on payments;
drop function if exists trg_payment_collection_status();
update payments set status = 'pending', updated_at = now() where status = 'partially_collected';
drop index if exists settlement_files_tenant_hash_key;
alter table payments drop column if exists collected_minor;

-- As in 20261228000200_payment_follows_order_total.sql.
create or replace function trg_payment_follows_total() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments p
     set amount_minor = new.total_minor, updated_at = now()
   where p.organization_id = new.organization_id and p.order_id = new.id
     and p.status in ('pending', 'pending_collection')
     and p.amount_minor is distinct from new.total_minor
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id);
  return null;
end $$;

revoke all on function trg_payment_follows_total() from public, anon, authenticated;

drop trigger if exists trg_payment_follows_total on orders;
create trigger trg_payment_follows_total
  after update of total_minor on orders
  for each row when (new.total_minor is distinct from old.total_minor)
  execute function trg_payment_follows_total();

-- So that migrating again applies it again.
delete from operix_meta.applied_migrations where name = '20261229000100_cod_partial_collection.sql';
commit;
```

Nothing is lost: the lines and the audit entries stay, and migrating again rebuilds the rest. Run on a throwaway database: see "Results".

## Production release blockers

**Do not import a real courier statement in production until both are closed.**

1. **What Bosta's "COD" column means.** SATURN reads it as cash collected, before fees. If it is the cash *to collect*, unpaid parcels would read as `collected`. Needs a real Bosta statement or Bosta's written answer. Not verified.
2. **Malformed comma files.** A row with an unquoted `1,900` that also lacks its last cell has the right number of cells, so it can't be told apart from a valid row. Example: columns `Tracking,Shipping Fees,COD,Notes`, row `T1,1,900,300` reads as 900 cash instead of 300, which can end as a false `collected`. Needs a real export that shows amounts are quoted or have no thousands comma, or a stricter import rule.

## Release steps

Each live step needs the owner's approval.

1. **Include the base branch** (`review/currency-pricing`, with `fix/audit-critical`): migrations `20261228000100` to `000300` and their code. With the old amounts due, orders paid in full would look partial.
2. **Pause statement imports**: nobody uses the COD page's import, and any automation that posts to `/v1/settlements/import` is off. Give API keys that import statements `finance:write`.
3. **Check, read-only.** The first query must return no rows, or the migration stops. The second lists dues to review:

   ```sql
   select organization_id, file_hash, count(*) from settlement_files group by 1, 2 having count(*) > 1;

   select p.organization_id, o.order_number, p.amount_minor as due, o.total_minor, p.status
     from payments p join orders o on o.organization_id = p.organization_id and o.id = p.order_id
    where p.method = 'cod' and p.amount_minor is distinct from o.total_minor
      and exists (select 1 from settlement_lines sl
                   where sl.organization_id = p.organization_id and sl.order_id = p.order_id);
   ```
4. **Migrate**, then **deploy** the code.
5. **Recompute check.** This must return no rows:

   ```sql
   select p.organization_id, count(*)
     from payments p
    where p.method = 'cod'
      and p.collected_minor <> coalesce((select sum(sl.amount_minor) from settlement_lines sl
           where sl.organization_id = p.organization_id and sl.order_id = p.order_id
             and sl.currency = p.currency), 0)
    group by 1;
   ```

   Rows mean the old code imported a statement after the migration. Correct them with (a write, safe to repeat):

   ```sql
   update payments p
      set collected_minor = coalesce((select sum(sl.amount_minor) from settlement_lines sl
            where sl.organization_id = p.organization_id and sl.order_id = p.order_id
              and sl.currency = p.currency), 0)::integer,
          updated_at = now()
    where p.method = 'cod'
      and exists (select 1 from settlement_lines sl
                   where sl.organization_id = p.organization_id and sl.order_id = p.order_id);
   ```
6. **Resume imports** only when both release blockers above are closed.

## Repeats, added cash and added fees

- A line needs a decision in three cases. Orders are compared, not tracking text, and each line counts once, for the first reason that fits:
  1. **identical:** same order, amount, currency, fee type and fee as an earlier line, in another file or this one;
  2. **added:** cash for an order that already has cash in the same currency, from an earlier file or an earlier line of this file;
  3. **fees:** a fee for an order that already has a fee of that type and currency from an earlier file. Different fees within one file are not questioned (two parcels).
- A reversal asks only when it is identical to an earlier line.
- No choice: 409 `settlement-repeats` with `count`, `identical`, `added`, `fees`, `tracking`. Nothing is saved.
- `skip` with nothing else left: nothing is saved, not even the file's hash. Returns `fileId: null`. The same file can still be sent with `count`.
- `skip` with other lines: the file is saved, so **the choice is final for that file**. The dialog says so.
- A corrected amount or fee can't be entered: `skip` keeps the first figure. The audit entry lists every skipped line with its order, cash, fee type and fee.
- In SATURN's simple format one line can hold cash and a fee. If only its fee needs the decision, `skip` leaves out its cash too. That can understate, never overstate, and the audit entry has it.

## Round 2: review findings

The reviewer's scripts were copied, pointed at `impl` and run. Two changes were needed: rows padded to the header's width (short rows are now refused), and an `event_type` in the inserted order event.

| # | Result |
| --- | --- |
| 1 | Total 500 → 300 → 500 with 300 collected: `partially_collected`, due 500. 500 collected, total raised to 900: partial, Bosta asks for 400. Then a reversal of 100: 400 of 900 |
| 2, 10 | Other tracking spelling: 409, identical. 300 then 500 of 700: 409, added |
| 3 | Both semicolon files: 300 collected, partial. `500,50` is refused |
| 4 | Refused, closed order with a return fee: 0 owed on Money and dashboard |
| 5, 6 | Warning in the migration; release steps above |
| 7 | One cancelled (700) and one pending (300): 300 pending |
| 8, 9, 11, new | Pound words read as EGP; short rows refused; unknown fee type saved as `other`; `rowsWithoutTracking` counted and shown |
| 12, 13, 15, 17, 18 | Done. 15 names the rows. 13 also lifts the limit on skipped lines |
| 14, 16 | Not changed: the audit entry is written after the import commits; deleting lines or changing a payment's currency by hand leaves `collected_minor` as it was |

**Added in `collections.ts`, approved in round 3:** when a reversal reopens a collected payment, its due catches up with the order total. Example: 500 collected, a refund lowers the total to 400, then 200 is reversed. The order now shows 300 of 400, not 300 of 500. Agent D's tests require it, and it follows from "partial follows the total both ways".

## Decisions the design did not spell out

- **Rows with more values than headers, or an unclosed quote, are refused.** Without this, an unquoted `15,000` splits into two cells and still reads as 15.
- **The courier export's currency is read** from a `Currency` / `العملة` column, or from `EGP`/`LE`/`جنيه` beside the COD amount. It was ignored, so dollars could count as pounds. A row whose two currencies disagree is refused.
- **Explicit "collected" headers:** collected, collected amount, cash collected, المبلغ المحصل. `التحصيل` and `قيمة التحصيل` count as the COD column.
- **Counts:** `otherCurrency` counts lines with cash; `noCodPayment` and `addedToEarlier` count orders.
- **Report:** `otherCurrencies` holds one summary per other currency. `paidMinor` in a summary is the plain sum, including over-collection, which is also shown apart.
- **Scorecard:** fees are summed once per order, so an order with two parcels does not double them.
- **`courier-owes` report:** new column "Collected so far"; `amount` is what is left; the question no longer says "paid".

## Existing tests changed (fixtures only, no assertion touched)

| Test | Change | Reason |
| --- | --- | --- |
| `kpis.test.ts` | Inserts `collected_minor` with the payment | A `collected` status without cash no longer sticks |
| `finance.integration.test.ts` | Sets `collected_minor` after inserting a line directly | The import service normally does it |
| `payment-amount.integration.test.ts` (two places) | Sets `collected_minor = amount_minor` instead of `status = 'collected'` | Same as the first |

New: `cod-settlement-reconcile.integration.test.ts`, `CodReconciliationPage.test.tsx`, `payment-state.test.ts`.

## Results (local Postgres, database `impl`)

Agent D added two tests after this run. The final counts are in `VERIFICATION_REPORT.md`, "Before the commit".

| Check | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint` | Pass |
| `RUN_DB_TESTS=1 pnpm test` | 236 files passed, 1 skipped; 1,993 tests passed, 3 skipped, 0 failed. Includes Agent D's 155 |
| Rollback, then migrate again (throwaway database, one partial payment) | Schema after the rollback identical to before the migration, payment `pending`. After migrating again: schema identical to the first time, payment `partially_collected`, 300 of 500 |
| Web `vitest run` | 49 files, 411 tests passed |
| Web build | Pass (existing chunk-size warning) |

**Not checked here:** a real Bosta statement; the live database. The screens were checked later in a browser, on local data (`EVIDENCE_LEDGER.md`).

## Open

- **Release blocker 1:** the meaning of Bosta's "COD" column (design question 1). Also in `NEEDS_FROM_YOU.md`.
- A file with an `amount` column is read as SATURN's format, in piastres. A courier file with `Amount` in whole pounds would be read 100 times too small: partial, not falsely collected.
- **Release blocker 2, comma files:** rows with extra cells, even empty ones, are refused (round 3). An unquoted `1,900` in a row that also omits its last column has the right number of cells and cannot be told apart from a valid row, so it can still be misread.
- `reconcile()` counts pound lines matched to an order in another currency as collected, although they do not count for that order's payment.
- The order page also shows an outstanding amount on cancelled and returned orders; the design gives no rule for them.
- The Money page still says "Courier owes you now" for delivered cash not yet reported collected.
- An order with a second payment does not follow its total (`trg_payment_follows_total` skips it). Older than this change, and no app screen or route creates one.
- Profit counts a refused, closed order as revenue. Older than this change and separate from collection; for the owner to decide.
