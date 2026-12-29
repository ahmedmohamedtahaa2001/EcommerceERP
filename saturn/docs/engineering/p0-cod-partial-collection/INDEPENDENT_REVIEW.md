# Independent review: COD partial collection

Agent E, 2026-12-29. Branch `fix/p0-cod-partial-collection`, uncommitted work on `fe7a40be86`. Paths are under `saturn/`; `C/` = `apps/api/src/contexts/`, `M/` = `supabase/migrations/`.

**Verdict: not ready.** The core rule holds for simple imports, but three cases still show an order as collected in full when the courier reported less. All three were run against Postgres (database `review`).

Severity: P0 financial integrity, P1 incorrect business behaviour, P2 non-critical, P3 improvement. "Run" = reproduced; "read" = from the code only.

## Findings

| # | Sev. | Origin | Where | Finding |
|---|---|---|---|---|
| 1 | P0 | Introduced | `M/20261229000100_cod_partial_collection.sql:82-94` | A total that dips and comes back leaves a false `collected` (run) |
| 2 | P0 | Pre-existing gap the new repeat check misses | `C/finance/settlements/service.ts:348-366` | The same cash under another tracking spelling is counted twice, with no question or warning (run) |
| 3 | P0 | Pre-existing misread; the new guard misses it | `C/finance/settlements/service.ts:40-53,133` | Semicolon files are also split on commas, so another cell can be read as the cash (run) |
| 4 | P1 | Introduced | `C/finance/payments/collection-sql.ts:19`, used by `finance/service.ts`, `dashboard/service.ts`, `digest/service.ts`, `report-library/catalogue.ts` | A refused order that was closed, with a return-fee line, is now owed in full by the courier (run) |
| 5 | P2 | Introduced | `M/20261229000100…sql:99-108` | The backfill judges orders with lines against a due that `20261228000300` did not repair (run) |
| 6 | P2 | Introduced | Deploy window | Statements imported by the old code after the migration stay `pending` with 0 collected (run) |
| 7 | P2 | Introduced | `C/platform/observability/module-analytics.ts:150-152` | "Pending collection" now includes cancelled and unshipped orders (run) |
| 8 | P2 | Introduced | `C/finance/settlements/service.ts:139-141` | A currency column holding `جنيه`, `ج.م` or `LE` refuses the whole file (run) |
| 9 | P2 | Pre-existing | `C/finance/settlements/service.ts:75-77,195` | A row that stops before the COD cell is saved as 0 cash (run) |
| 10 | P2 | Accepted in the design | `C/finance/settlements/service.ts:441` | A revised total is added to the old one and can read as collected; a warning is shown (run) |
| 11 | P2 | Pre-existing | `C/finance/settlements/service.ts:166-173` | An unknown `deduction_type` drops its fee silently (run) |
| 12 | P3 | Introduced | `C/analytics/scorecards/service.ts:284-289` | An order shipped by two carriers charges all its fees to both (read) |
| 13 | P3 | Introduced | `C/finance/settlements/routes.ts:10,63-78` | The audit entry drops changes and skipped lines after 200; `skipped` has no total beside it except `skippedRepeats` (read) |
| 14 | P3 | Pre-existing | `C/finance/settlements/routes.ts:51-56` | The audit entry is written after the import commits; if it fails, the import stands without one (read) |
| 15 | P3 | Introduced | `C/finance/settlements/collections.ts:47` | A sum above the 32-bit limit fails the import with a generic "value is not valid" 400 that names no row (22003 run; the 400 read) |
| 16 | P3 | Introduced | `collected_minor` | Deleting a file or lines, or changing a payment's currency, leaves `collected_minor` as it was (run). No app route does this today, tenant deletion aside |
| 17 | P3 | Pre-existing | `C/finance/settlements/service.ts` `report()` | A delivered order with nothing due is listed as "not collected", 0 outstanding (run) |
| 18 | P3 | Introduced | `M/20261229000100…sql` | No `lock_timeout`: a long read of `payments` makes the `alter table` wait, and everything behind it (read) |

### 1. A total that dips and comes back (P0)

Order total 500, statement 300. The total becomes 300, then 500 again.

| Step | status | due | collected |
|---|---|---|---|
| After the statement | `partially_collected` | 500 | 300 |
| Total 300 | `collected` | 300 | 300 |
| Total 500 again | **`collected`** | **300** | 300 |

The order is worth 500 and 300 was reported, but nothing is outstanding on any screen. No import is needed: the Shopify refresh rewrites `orders.total_minor` for known orders of any status (`C/integration/integrations/shopify/order-backfill.ts:559-566`), for example when an item is removed and put back.

Same cause:
- 500 collected, then the total rises to 900: still `collected`, and Bosta is asked for COD 0 on a confirmed order (run).
- A later reversal of 100 gives 400 of 500, not 400 of 900 (run).

The freeze is decision 2 of `DESIGN_REVIEW.md`. Its reason (a refund must not look like over-collection) only concerns totals that go **down**.

**Fix:** in `trg_payment_follows_total`, also update a `collected` payment when `new.total_minor > p.amount_minor`. The tests "a collected one is frozen … both ways" and the final invariant test (which compares with the payment's due, not the order's total) need to change with it.

### 2. Same cash, other tracking spelling (P0)

The repeat check and `addedToEarlier` compare tracking text. Lines also match by order reference. Due 600; file 1 has tracking `5141…`, file 2 has `05141…`; both name the order and 300. Result: `collected`, 600, with `addedToEarlier: 0` and no 409. A spreadsheet that turns tracking into `5.14E+09` or drops a leading zero does this.

**Fix:** build the key and `parcelsWithCash` from the matched order id, not the tracking number, and look up earlier lines by `order_id`. Two parcels of one order with equal amounts would then ask, which is the safe side.

### 3. Semicolon files (P0)

`splitCsv` splits on `,`, `;` and tab at once. The new "more values than headers" guard ignores extra cells that are empty, and spreadsheets end short rows with empty cells.

| Row (due 500, courier reports 300) | Saved |
|---|---|
| `Tracking;Shipping Fees;COD;Notes` / `T;1,900;300;` | 900 cash, `collected` |
| `Tracking;Address;COD;Shipping Fees;Notes` / `T;Nasr St, 1200;300;50;` | 1,200 cash, `collected` |
| `Tracking Number;COD;Shipping Fees;Notes` / `T1;1,250.50;50;` | 1 cash, 250.50 fee |
| `Tracking Number;COD;Shipping Fees;Notes` / `T1;500,50;40;` | 500 cash, 50 fee |

The first two were run to the payment, the last two through the parser.

**Fix:** pick one delimiter from the header line and split only on it. `500,50` is then refused as unreadable. In a comma file, an unquoted `1,250.50` before an empty last cell still shifts: accept extra empty cells only when every row has the same number of them.

### 4. Refused, closed orders (P1)

`closed` is reached from `delivered` and from `returned_to_sender`. The old test (no statement line) dropped a refused order once its return fee was on a statement. The new test (`codOpen`) keeps it. Order closed, COD 0, return fee 45: old query 0 orders owed; now cash position 500 and dashboard 1 order, 500. It never clears, because no cash will come. With no line at all the old code had the same fault.

**Fix:** count a `closed` order only if it has a `delivered` event (or no `returned_to_sender` event), in every delivered-order query that uses `codOpen`, and in `report()`.

### 5 to 9

- **5.** Order total 450, stale due 500 (item sum), 450 on a line: the repair skips it because it has a line, then the backfill makes it `partially_collected`. The brief says the live store has no statement lines, so nothing changes there; other businesses in the same database were not checked. **Fix:** set the due from the order total for these payments before step 6, or check for them first.
- **6.** The trigger correctly blocks the old code's `collected`, but the cash is not counted. **Fix:** make "run step 6 again after the deploy" a written release step, or pause imports.
- **7.** One cancelled order of 700 and one pending of 300 show 1,000 pending. The old figure was always 0. **Fix:** join `orders` and leave out cancelled and returned ones.
- **8.** The same words are accepted beside an amount (`POUND_WORDS`). The old code ignored the column. The refusal is safe but blocks ordinary Arabic files. **Fix:** map those words to `EGP` before `normalizeCurrency`.
- **9.** **Fix:** treat a missing cell (`undefined`) as unreadable; keep 0 for an empty one.

## Checked and found right

- **Status rule:** partial, exact, over, fee-only, negative, other currency, zero due, reversal. Writing `status = 'collected'` directly does not stick.
- **Trigger order:** the only non-internal triggers on `payments` and `orders` are the two in this change. A change of the due re-runs the status rule.
- **Migration:** applies on the base schema; running its SQL again over 6,700 more payments changed no row and took 4 ms (the column already existed, so this does not time the first `alter table`). Stops on duplicate files (existing test).
- **Import:** one transaction, advisory lock, unique file hash, payments locked in id order, deadlock retry. RLS refusal inside it saves nothing (existing tests, read and run).
- **Readers:** `payments_order_cod_key` allows one COD payment per order, so the joins do not multiply rows. Tenant filters are present in the changed joins. The new expressions read `payments`, so roles without `payments:read` no longer see every order as unpaid.
- **Bosta:** asks for the outstanding amount, 0 when collected or over-collected (see finding 1 for a raised total).
- **Access:** `finance:write` on the route, OpenAPI and `scopes.md` agree. No customer data in the audit entry or problem parameters; tracking numbers are there.
- **Parser:** quoted cells, trailing delimiters, blank rows, BOM with CRLF, no-break space. Refused safely: Arabic digits, four decimals, `L.E.`, a line break inside quotes, an inch mark. `sep=;` files are rejected as unknown. A "Total" row becomes an unmatched line.
- **Web:** both languages present, repeats dialog, honest wording (read; not opened in a browser).
- **Tests are not vacuous:** with the status trigger disabled, 44 of the 112 new COD tests fail. It was enabled again afterwards.

## Commands

| Command | Result |
|---|---|
| `pnpm db:migrate:operix` | 1 applied, 49 already applied |
| API: `vitest run cod- payment-amount finance kpis context-map audit-coverage openapi` | 152 tests passed; `kpis.test.ts` could not load because I ran it from `apps/api` |
| `vitest run apps/api/tests/kpis.test.ts` from `saturn/` | 4 passed |
| Web: finance, orders, i18n | 32 passed |
| `pnpm typecheck`, `pnpm lint` | Pass |

## Not checked

A real Bosta statement; the live database, its size and its locks; the screens in a browser; the full test suite and the build; Supabase's own roles (`anon`, `authenticated`), which this local database does not grant on `payments`.

---

# Round 2 review

Agent E, 2026-12-29. Code as of `DESIGN_REVIEW.md` rounds 2 and 3, still uncommitted. Database `review` recreated from `clean` and migrated. The first section above describes round 1 and is kept as it was.

**Verdict: no open P0 or P1.** Three new P2 and two accepted limits that can still give a wrong figure are listed below. A real Bosta statement is still needed before the first live import.

## Earlier findings

| # | Status | Evidence |
|---|---|---|
| 1 | Closed (run) | 300 of 500, total 300 then 500: `partially_collected`, due 500. 500 collected, total 900: partial, Bosta asks 400; after a reversal of 100, 400 of 900 |
| 2 | Closed (run) | Other tracking spelling, same order: 409, `identical: 1` |
| 3 | Closed (run) | Both semicolon files: 300 collected, partial. Comma rows with an extra empty cell are refused. See accepted limit A |
| 4 | Closed (run) | Refused, closed order with a return fee: owed +0, dashboard unchanged, not in `report()` |
| 5 | Closed as decided (run) | The migration warns with the count and leaves the due. The order stays partial until a person corrects it |
| 6 | Closed as documented (run) | See "Release steps" |
| 7 | Closed (run) | A cancelled 700 and a pending 300 add 300 |
| 8 | Closed (run) | `جنيه`, `ج.م`, `LE`, `L.E.` accepted. `جنيه مصري` is still refused, safely |
| 9, 11, 15 | Closed (run) | Short row refused; unknown type saved as `other`; overflow names the row |
| 10 | Closed across files (run) | 300 then 500 of 700: 409, `added: 1`. `skip` keeps 300 and does not keep the file; `count` then works. See accepted limit B |
| 12, 13 | Closed (read) | Fees filtered by the file's carrier; no audit cap |
| 17 | Closed (read) | Zero due and no cash is filtered out |
| 18 | Closed (run) | With `payments` held by another transaction, the migration stopped after 5.0 s with `55P03` |
| 14, 16 | Open, accepted P3 | Documented as known limits |

## New findings

| # | Sev. | Where | Finding | Fix |
|---|---|---|---|---|
| R1 | P2 | `IMPLEMENTATION_REPORT.md`, "Rollback" | After the schema rollback, `migrate.ts` says "50 already applied" and does **not** put `collected_minor` back, so redeploying the new code would fail (run) | Add `delete from operix_meta.applied_migrations where name = '20261229000100_cod_partial_collection.sql'` to the rollback. With it, migrating again worked |
| R2 | P2 | `C/finance/settlements/service.ts:419-432` | A re-export with a corrected **fee** adds it to the old one: 50 then 55 gives 105, with `skip` too. A fee-only file is accepted with no question (run). Cash and status are not affected | Ask when a fee of the same type already exists for the order from an earlier file |
| R3 | P2 | `C/finance/settlements/service.ts:419-420` | Two different amounts for one order **in the same file** are added without a question: 300 and 500 of 700 is `collected`, 800. The over-collected warning shows only when the sum passes the due (run) | Count them, but show a warning; or ask |
| R4 | P3 | `trg_payment_follows_total` | An order with a second payment never follows its total: COD 500 collected, total 900, stays `collected` (run). The rule is older than this change, and no code writes a second payment | None needed now |
| R5 | P3 | `IMPLEMENTATION_REPORT.md`, "Repeats and added cash" | "Reversals never ask" is not exact: an identical second reversal does ask (run) | Correct the sentence |

## Accepted limits that can still give a false figure

- **A. Malformed comma files.** `T,1,900,300` under `Tracking,Shipping Fees,COD,Notes` still reads 900 cash and is `collected` on a due of 500 (run). It has the cell count of a valid row, so the parser cannot tell. It needs an unquoted comma **and** a missing last cell.
- **B. A person choosing `count`** for a corrected amount. The dialog warns.

## Attacks that found nothing

- **Trigger:** refund then restore; refund then reversal (due catches up: 400 of 400, then 300 of 400); total to 0 and back; 20 imports racing an uncommitted total increase, all partial.
- **Added cash:** dollars then pounds are not mixed; a line unmatched in one file and matched in a later one counts once; a partial `skip` is final for its file.
- **Invariant:** of all orders made in this run, the only `collected` payment with less cash than the order total was R4.

## Release steps, run locally

- Old code on the new schema (`update payments set status='collected', collected_at=now()`): the payment stays `pending` with 0 collected and no collected time.
- The three SQL blocks of the implementation report were taken from the file and run. The check in step 5 found the row, the correction made it `partially_collected` with 300, and the check then returned nothing.
- Rollback SQL plus the function of `20261228000200` ran without error. See R1 for migrating again.

## Tests

| Command | Result |
|---|---|
| `RUN_DB_TESTS=1 vitest run` from `saturn/` | 1,984 passed, **1 failed**, 3 skipped |
| The failing file, `sync-stale-runs.integration.test.ts`, alone, three times | 11 of 11 each time. This change does not touch the sync code or that test, so it looks timing-dependent; the cause was not investigated |
| Web `vitest run` | 411 passed |
| `pnpm typecheck`, `pnpm lint` | Pass |

**Not checked:** a real Bosta statement, the live database, the screens in a browser, the web build.

---

# Round 3 review

Agent E, 2026-12-29. Only what changed after round 2 (`DESIGN_REVIEW.md`, round 4). Database `review` recreated from `clean`; migration MD5 `06a75a43…`, unchanged.

**Verdict: no open P0 or P1.**

## Decision logic (run)

| Case | Result |
|---|---|
| 300 then 500 of 700 in one file | 409, `added: 1`, nothing saved. `skip`: partial, 300. `count`: `collected`, 800 |
| Reversal line, then cash, same file | Not questioned; the sum is right (−100 + 500 = 400) |
| Cash, reversal, cash in one file | 409, `added: 1` |
| Dollars, no currency named, pounds in one file | Only the third line is questioned: no currency means the order's |
| Two tracking numbers of one order, same file | 409, `added: 1` |
| Fees 50 and 60 of one type in one file | Accepted, as decided |
| Fee of the same type from an earlier file | 409, `fees: 1`; `skip` leaves it out, another fee type is kept |
| Six different files for one order at once | One saved, five got the 409 |
| 250 random orders, three files each, always `skip` | 14 `collected`; each had a single pound line that covered the whole due. 441 files asked |

I found no way to a false `collected` without `count`, apart from accepted limit A of round 2 (malformed comma file) and N1 below.

- **409 parameters:** `count` equals `identical` + `added` + `fees`; a line counts once.
- **Audit:** skipped lines carry order, currency, amount, fee type and fee. No customer data.
- **Web (read, and its component test run):** the dialog lists only the reasons that apply; one neutral toast; texts in both languages, also for the problem message. Not opened in a browser by me.
- **Rollback block, run as written:** columns, triggers, functions with their grants, and indexes of `payments` and `settlement_files` were identical to `clean`; the partial payment became `pending`. Migrating again applied the file, gave the same schema as before, and the payment was 300 of 500 again.

## New findings (both P3)

| # | Finding | Suggestion |
|---|---|---|
| N1 | A real second reversal of the same amount is questioned as identical. If the person chooses `skip`, cash stays too high and a payment can stay `collected`. The dialog's title and help speak only of cash counted twice (skip not run to that end state) | Name reversals in the dialog |
| N2 | In SATURN's simple format, one line can hold new cash **and** a fee of a known type. `skip` drops both, so 500 of 500 stayed `pending` (run). It errs on the safe side, and the audit entry has the amounts | State it in the dialog or the file format's description |

## Tests

COD, payment, finance, KPI and OpenAPI tests: 203 passed. Web finance and i18n: 10 passed. Typecheck and lint pass. The full suite was not run again in this round.

## All findings, all rounds

"Limit" = accepted and documented. "Pre-existing" = older than this change and left as it is.

| Finding | Severity | State |
|---|---|---|
| 1. Total dips and returns, or rises after collection | P0 | Fixed |
| 2. Same cash, other tracking spelling | P0 | Fixed |
| 3. Semicolon files split on commas | P0 | Fixed; limit: a comma file with an unquoted amount and a missing last cell |
| 10. Revised amount in a later file | P0 (raised) | Fixed: asks. Limit: a person can choose `count`, and a corrected amount can't be entered |
| R3. Two amounts in the same file | P0 (raised) | Fixed: asks |
| 4. Refused, closed orders owed | P1 | Fixed |
| 5. Stale due at migration | P2 | Limit: warning and a query; a person decides |
| 6. Old code during the deploy | P2 | Limit: release steps |
| 7. Pending includes cancelled orders | P2 | Fixed |
| 8. Pound words in the currency column | P2 | Fixed |
| 9. Row shorter than the columns used | P2 | Fixed |
| 11. Unknown fee type dropped | P2 | Fixed |
| R1. Rollback could not be migrated again | P2 | Fixed |
| R2. Corrected fees add up | P2 | Fixed: asks |
| 12. Fees charged to both carriers | P3 | Fixed |
| 13. Audit list cut at 200 | P3 | Fixed |
| 14. Audit entry written after the commit | P3 | Pre-existing, limit |
| 15. Overflow message | P3 | Fixed |
| 16. `collected_minor` after deleting lines by hand | P3 | Limit |
| 17. Zero-due orders in the report | P3 | Fixed |
| 18. No `lock_timeout` | P3 | Fixed |
| R4. Order with a second payment | P3 | Pre-existing, limit |
| R5. Wording on reversals | P3 | Fixed |
| N1. Skipping a real equal reversal | P3 | Open |
| N2. Skip drops cash and fee on one line | P3 | Open |
| Meaning of Bosta's "COD" column | Not rated | **Open: needs a real statement before the first live import** |

---

# Resolutions after round 3 (orchestrator)

- **N1, N2 (P3):** fixed as text. The dialog now tells the person to count a real second reversal, and says that a skipped line is left out whole. The behaviour is unchanged, so a wrong choice is still possible. This wording was not reviewed again by Agent E.
- **Browser:** checked by the orchestrator on local data, see `EVIDENCE_LEDGER.md`.
