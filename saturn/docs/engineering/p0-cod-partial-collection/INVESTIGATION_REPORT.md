# P0-2 COD partial collection: investigation report

Agent A, 2026-12-29. Branch `fix/p0-cod-partial-collection` at `df3412f279`. Read-only: no database, test run or live system was used.

- Paths are relative to `saturn/`. `C/` = `apps/api/src/contexts/`, `M/` = `supabase/migrations/`.
- Every claim is **VERIFIED** (read in the source at the line given; parser examples were run in Node) unless tagged **INFERRED** or **UNKNOWN**. Nothing here was executed against Postgres.
- An earlier audit covers the same bug: `docs/research/saturn-operational-integrity-audit/` (P0-2). It is untracked in the main working tree and absent from this worktree. Its reproductions (2A to 2I) are cited, not repeated.

## 0. The bug

`C/finance/settlements/service.ts:270-277`: for each line that matches an order, `update payments set status='collected', collected_at=now() where method='cod' and status<>'collected'`. There is no condition on amount, currency, deduction or order status. The courier export emits one line for COD plus one per fee, fees with `amountMinor: 0` (`:135-140`), so any of these lines triggers it.

- `collected_at` is the time of the first matched line, not of full payment. `payments.updated_at` is not touched.
- Lines are saved correctly, so the true received amount can be rebuilt from `settlement_lines`.
- The code on local `main` is identical at this point.

## 1. Writes to `payments`

| Writer | Effect | Notes |
|---|---|---|
| `C/sales/orders/pg-store.ts:620-631` | insert, `pending`, `amount_minor` = sum of items | The only insert in the API. Used by console/API orders, quotes (`C/sales/quotes/service.ts:240`), channels (`C/sales/channels/service.ts:120`), Shopify webhook and backfill (`C/integration/integrations/shopify/service.ts:804`) |
| `C/finance/settlements/service.ts:271` | `collected`, `collected_at` | The bug. The only live status writer |
| `C/finance/payments/cod-service.ts:17-25` | sets status; **overwrites `amount_minor` with the collected amount** | Dead: no importer. The wired `CodService` is `C/sales/risk/service.ts` (confirmation tasks; `C/finance/cod/routes.ts:6`). Do not reuse |
| `C/platform/platform/service.ts:374-394` | deletes all rows of an organization | Tenant deletion |

No write to `payments` exists in:

- Order item edit: `C/sales/orders/edit-service.ts:170-178` updates `orders` only.
- Shopify money refresh: `C/integration/integrations/shopify/order-backfill.ts:559` updates `orders` only. `refreshImported` (`shopify/service.ts:874-970`) replaces lines only.
- Returns and exchanges (`C/fulfillment/returns/`).
- Migrations on this branch: `payments` appears only in the table, indexes, RLS and `collected_at` (`M/20261119000300:50`).
- `apps/mcp` and `automations/`. `scripts/seed-ux.mjs:116` and `scripts/perf/load.mjs:118` create orders through the API.

Consequences:

- Only `pending` and `collected` are ever written. `failed`, `returned`, `pending_collection` have readers but no live writer.
- `C/finance/reconciliation/reconciler-service.ts:48,107` inserts orders with **no** payment row; `loadDetails` then throws "has no payment row" (`pg-store.ts:220`).

## 2. Readers: a 300 of 500 collection

(a) today (`collected`). (b) stays `pending`, `collected_at` null. (c) new status `partially_collected`, `collected_at` null.

### 2.1 Readers of `status` / `collected_at`

| Reader | (a) | (b) | (c) |
|---|---|---|---|
| KPI `cod_collected_minor`, rate: `C/analytics/kpis/service.ts:162-178` | 500, 100% | 0, 0% | 0, 0% |
| Daily report: `C/analytics/reports/service.ts:57` (Reports page, MCP daily summary) | 500 | 0 | 0 |
| Delivery analytics: `C/fulfillment/delivery-analytics/service.ts:88-95` (Delivery page) | 500, gap 0 | 0, gap 500 | same as (b) |
| Morning playbook: `C/automation/playbooks/service.ts:63` | 500 | 0 | 0 |
| CRM alert `COD_UNMATCHED`: `C/customers/crm/service.ts:552-562` | 0 uncollected | 500 | 500 |
| CRM `codOutcomes`: `crm/service.ts:98` | collected +1 | none | none |
| Module analytics: `C/platform/observability/module-analytics.ts:149-150` | 500 collected | 0 collected, 0 pending | same as (b) |
| Digest "cash collected": `C/analytics/digest/service.ts:134,167` | 500 | 0 | 0. **500 if `collected_at` is set: there is no status filter** |
| COD sent to Bosta: `C/integration/integrations/bosta/service.ts:187-188,306` | **0** | 500 | 500 |
| Risk "prior refusals": `C/sales/risk/service.ts:371` | n/a (`failed` never written) | same | same |

- (b) and (c) stop the overstatement but **understate** to 0. A correct figure needs the received amount from `settlement_lines`, not a status alone.
- **Bosta, case (a):** the query covers `confirmed`, `allocated`, `label_created` (`bosta/service.ts:197`). A fee-only line matched to an unshipped order (by order number) makes SATURN create the parcel with COD 0, so the customer pays nothing. In (b)/(c) the full 500 is requested again; `due - received` is right, floored at 0.
- **Module analytics:** `pending` filters on `pending_collection`, never written, so it always reads 0 (existing bug).
- **CRM collection-rate alert can never fire:** it reads `cod_collection_rate` (`crm/service.ts:564`), but the metric is `cod_collection_rate_percent` (`kpis/service.ts:175`), so it falls back to 100.

### 2.2 Readers of "a settlement line exists" (= settled)

These ignore payment status, so **(a), (b) and (c) all show the same wrong value**. Fixing only the payment status leaves them wrong.

| Reader | Shows for 300 of 500 | Also |
|---|---|---|
| Cash position: `C/finance/finance/service.ts:268-273` (Money page) | courier owes 0 | a fee-only line also hides 500 |
| Money chain `deliveredNotSettled`: `finance/service.ts:195-198` | settled | |
| Dashboard `codUnpaid`: `C/analytics/dashboard/service.ts:126-130` | not listed | |
| Digest "courier owes": `C/analytics/digest/service.ts:143-145,168-170` | 0 | |
| Report `courier-owes`: `C/analytics/report-library/catalogue.ts:471-481` | not listed | |
| Order profit `has_settlement`: `C/finance/finance/order-profit.ts:146,169` | fees treated as actual | a COD-only line makes fees 0 and "not estimated", so profit is overstated |

They count `closed` as delivered, but `closed` is also reached from `returned_to_sender` (`packages/domain/src/order-state-machine.ts:59-60`). A refused, closed order with no line is shown as owed.

### 2.3 Readers that add up the lines

| Reader | Result for 300 of 500 | Defects |
|---|---|---|
| `report()`: `settlements/service.ts:396-428` (COD page) | `short`, 300/500: correct | ignores line currency: 500 USD on an EGP 500 order is `paid`. Fee-only delivered = `short` 0/500. Refused orders not listed |
| Money chain collected: `finance/service.ts:206-214` | 300: correct | ignores line currency |
| `reconcile()`: `settlements/service.ts:333-364` | see section 3 | |
| Governorate fees: `finance/service.ts:464-468` | correct | |
| Settlement playbook: `C/automation/playbooks/service.ts:144-181` | line counts only | |
| Carrier scorecard: `C/analytics/scorecards/service.ts:284-286` | uses **COD amount of one arbitrary line as shipping cost** | existing bug; should use deductions |

### 2.4 Not dependent on collection

Order list and filters (method only; "payment status" is Shopify's `financial_status`), order export, routing, confirmations, recipes (amount due), customer statistics (`orders.total_minor`), CRM total spent (sum of `amount_minor`). `GET /v1/orders/:id` returns `payment.status` (`pg-store.ts:154-166`) and the web type is a plain string (`apps/web/src/lib/api/orders.ts:64`), but no web page or MCP tool reads it. A new status would not break the UI; it would also not be shown.

## 3. Callers

| Entry | Guard | Notes |
|---|---|---|
| `POST /v1/settlements/import`: `C/finance/settlements/routes.ts:35-54` | `reports:read` | The only `importFile` caller. No body schema. Audited after commit |
| `GET /v1/settlements/report`: `routes.ts:22-33` | `finance:read` | |
| `GET /v1/reconciliation/daily`: `C/finance/reconciliation/routes.ts:23-35` | `reports:read` | |
| `POST /v1/playbooks/settlement-analysis`: `C/automation/playbooks/routes.ts:61` | `reports:read` | |
| `apps/web/src/pages/finance/CodReconciliationPage.tsx:31-41` | - | Toast shows imported/matched/unmatched only; nothing about short or refused lines |
| `docs/automation/cod-email-attachment-to-settlement-import.json`, `docs/automation/make/cod-settlement-import.json` | API key | Templates that post to the import route |
| `apps/mcp` | - | No settlement tool |

- `reconcile()` compares orders **created** that day with files **imported** that day, reports `remittedMinor = collectedMinor` (`:361`) and mixes currencies. It treats collection and remittance as one, against the business rules.
- Unused: `settlements/import.ts` (own parser), `C/finance/reconciliation/service.ts` (stub), `C/finance/accounting/service.ts` (empty).
- The page says "Importing the same file twice changes nothing" (`apps/web/src/pages/finance/i18n.ts:256`): true only for byte-identical, non-simultaneous files.
- Tests: `apps/api/tests/cod-risk-settlement-routing.test.ts:326` imports one **unmatched** line. No test covers the `collected` update.

## 4. Amount due

**This branch.** `payments.amount_minor` = sum of quantity x unit price (`pg-store.ts:557,628`). `orders.total_minor` takes the discounted, shipped total when given (`:569`). They differ whenever there is a discount, shipping or tax. Neither an item edit nor a Shopify refresh updates the payment.

- Shopify: `total` = `current_total_price` (`shopify/inbound.ts:141-160`). Method is `prepaid` only when `financial_status = 'paid'` at import, otherwise `cod` (`:336`), so a `partially_paid` order is COD with the **full** total due. The method is never revised.

**`fix/audit-critical`** (`cc8013dba6`, `231bb7f4a6`), merged into `review/currency-pricing` and contained in `fix/qa-e2e-20261228`; not in local `main`. The two migrations are byte-identical on the first two.

| Change | Effect |
|---|---|
| `pg-store.ts` insert | due = `amounts.totalMinor`, else items |
| `edit-service.ts` | subtotal stored after the discount |
| `20261228000200` trigger on `orders.total_minor` | sets `amount_minor` to the new total **only while status is `pending` or `pending_collection`** and the order has one payment |
| `20261228000300` repair | same, once, **skipping orders that have any settlement line** |

That branch's test comment says 97% of the store's payments were the items' sum rather than the total owed.

### What the fix must do to be compatible

1. **Release order.** If "received >= amount due" ships before those changes, a discounted order paid in full is judged partial. Shipping it after them is required, or the due must be read from the order total.
2. **A new status freezes the due.** With `partially_collected` the trigger stops following the total. Staying `pending` keeps it following. If a new status is chosen, a later migration must redefine the trigger function to include it.
3. **Status goes stale when the total moves.** With `pending`, a total lowered to at or below the received amount leaves a fully covered payment `pending` until the next import. Re-evaluate, or derive the state when reading.
4. `collected` is a frozen fact in the trigger. If the total rises afterwards, due and total differ on purpose. A reversal that reopens the payment makes it follow again.
5. The repair skips orders with lines, so their due can stay wrong. The brief says 0 payments are `collected` on je-x; whether it has settlement lines is **UNKNOWN** here.
6. The trigger's comment says people who edit orders may not write payments. RLS says otherwise (section 5).
7. Use a migration timestamp after `20261228000400` (the latest, on `fix/qa-e2e-20261228`). `review/currency-pricing` does not change `C/finance` beyond this branch's base.

## 5. Transactions, idempotency, access

**Transactions.** `withOrg` is one transaction per call (`apps/api/src/infrastructure/supabase/with-org.ts:36-56`). `importFile` makes three: hash check (`:198`), insert of file + lines + payment updates (`:220`), summary (`:283`). A failure in the second rolls back the whole file.

**Idempotency.**

- The hash check is outside the insert transaction, and `settlement_files` has only a primary key; its index is on `(organization_id, organization_id)` (`M/20261119000100:1725,2404`). Two simultaneous uploads can both save, doubling received money (reproduced as 2H in the earlier audit).
- The hash is of raw bytes. One extra blank line, or a re-export, is a new file and counts again. There is no per-line key.
- The carrier is not in the hash: a file uploaded under the wrong carrier cannot be re-imported under the right one.
- A unique index on `(organization_id, file_hash)` fails to build if duplicates exist; check first.

**Locking.** No `for update` or advisory lock. Row locks are taken in file order, so two files sharing orders in opposite order can deadlock (INFERRED). Any "sum lines, then set status" step must lock the payment row first, in a fixed order, or two concurrent part-payments can each miss the other. `payments_order_cod_key` guarantees one COD payment per order (`M/20261209000100:33`).

**Matching.** Rank: shipment tracking, Shopify tracking, order reference (`:234-247`), `limit 1` with no tie-break. Order status is not checked, so cancelled or refused orders match.

**RLS** (`M/20261119000200:456-459`; rewritten, same meaning, in `M/20261201000200`):

| Table | Read | Insert/update/delete |
|---|---|---|
| `payments` | `payments:read`, `orders:read` | `payments:record`, `refunds:request`, `refunds:approve`, `orders:create`, `orders:update` |
| `settlement_files`, `settlement_lines` | `payments:read` | `payments:record` |

- `ops_app` has select, insert, update, delete on all tables (`:607`). Only `audit_log` is append-only: **settlement tables are not**.
- `payments:record` is held by owner and finance. A sales agent, support or manager may update `payments` at the RLS level; no API route exposes it today.

**Route vs RLS.**

- `reports:read` lets a manager, sales agent, viewer or warehouse supervisor reach the import. RLS then refuses the insert, returned as 403 (`apps/api/src/app.ts:817`).
- **API keys bypass RLS.** The authenticator binds a user only for sessions (`C/platform/auth/request-authenticator.ts:61` vs `:65-74`), so key requests run in the service context. A key with the read-only scope `reports:read` can import a statement and mark payments collected. The code path is VERIFIED; that the live login role is exempt from RLS is INFERRED.
- `finance:write` already exists and maps to `reports:finance`, held by owner and finance (`apps/api/src/infrastructure/supabase/permissions.ts:43`). `packages/contracts/src/openapi.ts:1160` and `docs/api/scopes.md:18` must change with the route.
- Roles with `orders:read` but not `payments:read` (warehouse, warehouse supervisor, production manager) cannot see settlement lines, so the dashboard's `not exists` is always true: they see every old delivered COD order as unpaid. A view or subquery in the fix has the same trap.

## 6. Parser (`C/finance/settlements/service.ts:38-145`)

| Input | Result | Risk |
|---|---|---|
| Export: `N/A`, `(500)`, `500 USD`, `٥٠٠`, `1.250,50`, `500.505` | `poundsToMinor` null, then `?? 0` (`:135`) | unreadable money becomes 0, silently, and today marks collected |
| Export: unreadable fee | 0, line dropped (`:138-139`) | fee lost |
| Export: negative fee | `Math.abs` (`:138`) | a fee refund counts as a charge |
| Simple: `150.50` / `1,250` (quoted) / `1e5` | `parseInt` gives 150 / 1 / 1 (`:105`) | wrong by up to 1000 times |
| Simple: `N/A`, blank | 0 | silent |
| Negative amounts | accepted in both shapes | legitimate reversal, but today marks collected |
| Any header `amount` or `net` | the **simple** format is used, in **piastres** (`:94-97`), even if a `COD` column exists | a courier file with tracking, COD, fees and Net (pounds) reads Net as piastres and ignores COD and fees |
| `net` column | stored as the collected amount | net is after fees, so a full collection looks partial |
| Unknown currency text | `normalizeCurrency` null, then the order's currency (`:110,254`) | a mistyped foreign currency becomes EGP |
| Unknown `deduction type` | type and amount both dropped (`:111`) | fee lost |
| Above 2,147,483,647 | Postgres integer error 22003; whole file refused | safe, but does not name the line |
| Quoted line break | rows are split first (`:87`) | row broken |
| Header only | file saved, 0 lines | |

Whether real Bosta statements contain `Net`, blanks or text amounts is **UNKNOWN**; no sample is in the repository.

## 7. Schema limits

- `payments` has no received amount, no balance, and no link to lines. `status` is free text with no check constraint, so a new value needs no migration, and nothing prevents a wrong one.
- `amount_minor` means the amount due. Overwriting it with the received amount (as the dead service does) destroys the due.
- `settlement_lines` has one amount: cash from the customer and money remitted by the courier are not separated. It has no line number, raw text, payment link, line type or reversal marker.
- Amounts are 32-bit integers (up to about 21.4 million pounds each); sums are 64-bit.
- `settlement_lines.order_id` has no foreign key (`M/20261119000100:947-958`; only file and organization keys at `:3315-3323`). Deleting an order leaves its lines.
- No unique rule on file hash; no way to void an imported file.

## 8. Constraints for the design

1. Decide per order after all lines are saved: received = sum of `amount_minor` over the order's lines **in the payment's currency**; collected only when due > 0 and received >= due. Lock the payment first.
2. Fees never count as collection. Reversals must be able to reopen a payment that this logic collected; a payment marked collected with no line behind it should be left alone.
3. `collected_at` only on full collection, because the digest reads it without a status filter.
4. Fix the section 2.2 readers together with the status, or Money, dashboard, digest and `courier-owes` still hide the shortage.
5. Refuse unreadable amounts and name the line; never save them as 0.
6. Make the file insert itself the duplicate check (unique index and `on conflict do nothing`).
7. Release after, or together with, `fix/audit-critical`.
