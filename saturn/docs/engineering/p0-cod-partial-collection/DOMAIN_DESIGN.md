# COD partial collection: domain design

Date: 2026-12-29. Branch: `fix/p0-cod-partial-collection`. Status: design, nothing implemented.

**How this was checked.** Everything about current behaviour was read from the code in this worktree and, where named, from `fix/audit-critical`. The SQL below has **not been run**: Docker was off and no Postgres is installed on this machine. The live facts (no settlement files or lines, 0 collected, 6,682 pending) come from the brief.

## 1. Decision

Use **option 2 plus one small guard trigger**:

1. Add `payments.collected_minor`: the net cash the courier's statements report for this order, in the payment's own currency.
2. Add the status `partially_collected`.
3. The import **recomputes** `collected_minor` from `settlement_lines`, under a row lock. It never increments it.
4. A `before` trigger on `payments` **derives** the status from `amount_minor` and `collected_minor`. No code path can claim `collected` without enough recorded cash.
5. The import refuses what it cannot read, and asks a person about lines that look like repeats.

`settlement_lines` stays the evidence. `collected_minor` and `status` are derived from it and can be rebuilt at any time.

Why the trigger is worth having:

- The amount due can change inside another trigger (`trg_payment_follows_total` on `fix/audit-critical`), where no settlement code runs.
- During a deploy, old code still runs `set status = 'collected'`. With the trigger, that cannot take effect.
- The rule lives in one place.

## 2. Meanings

| Fact | Where it lives | What it does not say |
| --- | --- | --- |
| Fulfilment | `orders.status`, `shipments.status` | Whether cash was collected |
| Customer cash collection, as reported | `settlement_lines.amount_minor`, summed in `payments.collected_minor` | Whether the money reached the business |
| Courier fees | `settlement_lines.deduction_minor` | Anything about collection |
| Courier remittance | **Not recorded in SATURN today** | – |

- **Amount due (D)** = `payments.amount_minor`.
- **Collected (C)** = the sum of `amount_minor` over lines matched to the order **in the payment's currency**. It is net of negative lines and can be negative.
- **`collected`** means: courier statements report at least the full amount due, in the same currency. It does not mean the courier paid the business.
- **Outstanding** = `greatest(D − greatest(C, 0), 0)`.
- **Over-collected** = `greatest(C − greatest(D, 0), 0)`. It is always shown separately and never offsets another order's shortage.
- **`collected_at`** = when SATURN recorded the payment as fully covered. It is null in every other state. It is not the courier's collection date, which the statements we parse do not give.

## 3. State table (COD payments)

| D | C | Status | `collected_at` | Shown as |
| --- | --- | --- | --- | --- |
| > 0 | ≤ 0 | `pending` (or `pending_collection` if it already was) | null | Not collected; a negative C is flagged |
| > 0 | 0 < C < D | `partially_collected` | null | Collected C, outstanding D − C |
| > 0 | = D | `collected` | kept if already collected, else now | Collected |
| > 0 | > D | `collected` | same | Collected, plus over-collected C − D |
| ≤ 0 | any | `pending` | null | Needs review; if C > 0, over-collected |

- **`failed` and `returned` are never changed by the trigger.** Nothing in the app writes them today, but risk scoring and CRM read `failed`. Cash on such a payment is still recorded in `collected_minor` and should be flagged.
- **Zero or negative due never becomes `collected`.** If the due is corrected later, the trigger re-evaluates.
- **Prepaid payments** are untouched.

Every transition between the four managed states is allowed in both directions, because status is a function of D and C.

## 4. Rules by case

| Case | Rule |
| --- | --- |
| Several collections | Each is a line; C is their sum |
| Fee-only line | Adds 0 to C. Status does not change |
| Line with an amount and a fee | The amount counts in full; the fee is stored separately. It is neither subtracted from nor added to the amount |
| Other currency | Line is stored and matched, not counted, and reported as `otherCurrency`. No conversion |
| No currency named | The order's currency, as today |
| Currency named but not recognised | **File refused.** Today it silently becomes the order's currency |
| Refund or reversal in a statement | A negative line lowers C. A collected payment can go back to partial or pending, and `collected_at` is cleared. The lines and the audit entry keep the history |
| SATURN `refunds` | Do not change C. Paying a customer back is a different fact from the courier's collection |
| Correction of a wrong line | A new opposite line, never an edit or delete. There is no screen for this today |
| Unreadable amount or fee | **File refused**, naming the rows. Today it is saved as 0 |
| Empty or `-` amount | 0, as today: the statement reports no cash for that row |
| `net` column | Not an amount collected, because fees are already taken out. Remove it as an alias; a file with only `net` is refused |
| Line that matches no order | Stored, listed as unmatched, counts for nothing |
| Line matched later | Whatever sets `order_id` must call the same recompute in the same transaction. No such feature exists today |

### Parser details to fix

These all let a wrong number through today:

- The simple format uses `parseInt`: `150.75` becomes 150 and `15,000` becomes 15. Accept only `^-?\d+$` within the integer range.
- `amount` and `net` share one lookup, so a file with `net` before `amount` uses `net`.
- `ALIASES.cod` mixes "collected" names with "COD amount", and the first header in file order wins. When both kinds are present, use the explicit collected column.
- The match query ends in `limit 1`. When the best-ranked rule finds **more than one** order, treat the line as unmatched rather than choosing one.

## 5. Repeated statements

**Same file.** The hash is unique per business. The second import inserts nothing and returns `duplicate: true`.

**Same statement exported again with a different hash.** SATURN cannot prove that a repeated line is a duplicate: a second real collection of the same amount looks identical. Counting it could turn a real partial (50 + 50 of 100) into a false `collected`. Dropping it silently could hide real cash. So a person decides:

- A line is a *possible repeat* when it carries money (amount or fee) and an already **matched** line of the business has the same tracking number, amount, currency, fee type and fee. A second identical line inside the same file counts too.
- By default the import saves **nothing** and answers 409 `settlement-repeats` with the number of repeats and some tracking numbers.
- The person sends it again with one of two choices:
  - `repeats: "skip"` imports the other lines. The skipped lines are listed in the audit entry; their originals are already stored.
  - `repeats: "count"` imports everything, as separate collections.
- The choice is written to the audit entry.

**Limit that remains.** A re-export with a *revised* amount for the same parcel (400, then 600 as the new total) does not look like a repeat, and would sum to 1,000. The import returns `addedToEarlier`: the number of parcels that already had cash from another file. The screen shows it as a warning. See open question 3.

## 6. Concurrency

The import is one transaction, in this order:

1. `select pg_advisory_xact_lock(hashtext('settlement-import:' || org))`. One import per business at a time. Without it, two overlapping re-exports could both pass the repeat check.
2. `insert into settlement_files … on conflict (organization_id, file_hash) do nothing returning id`. No row returned means duplicate: read the existing id and stop.
3. Match the lines, check for repeats, insert the lines.
4. Lock the payments of the distinct matched orders, always in id order:
   ```sql
   select id, order_id, amount_minor, collected_minor, status
     from payments
    where organization_id = $1 and method = 'cod' and order_id = any($2::uuid[])
    order by id
      for update;
   ```
5. In a **separate statement**, so it sees everything committed before the lock was granted:
   ```sql
   update payments p
      set collected_minor = coalesce((
            select sum(sl.amount_minor) from settlement_lines sl
             where sl.organization_id = p.organization_id
               and sl.order_id = p.order_id
               and sl.currency = p.currency), 0)::integer,
          updated_at = now()
    where p.organization_id = $1 and p.id = any($2::uuid[])
   returning p.id, p.order_id, p.status, p.amount_minor, p.collected_minor;
   ```

Steps 4 and 5 are one function, `recomputeCollections(client, orgId, orderIds)`, used by every future writer of lines.

**Deadlocks.** The import never locks `orders`, so it cannot cycle with a single order edit. The Shopify money refresh (`order-backfill.ts`) updates many orders in one statement; once `trg_payment_follows_total` is live, that also locks many payments in no fixed order. A cycle is then possible. Postgres aborts one side and nothing is half-saved. `importFile` should retry the whole transaction up to 3 times on `40P01`.

**Tenancy.** Every query keeps its `organization_id` filter as well as RLS. The payments update must touch exactly the rows that were locked; if not, fail the import.

## 7. Migration

`supabase/migrations/20261229000100_cod_partial_collection.sql`. It sorts after `20261228000400`, the latest found on any local branch.

```sql
-- COD payments keep how much cash the courier's statements report, and their
-- status follows from it. settlement_lines stays the record; this is derived.
-- 'collected' = reported in full, in the payment's currency. It does not mean
-- the courier has paid the business.

-- Same order as an import, so a running one cannot deadlock with this.
lock table settlement_files, settlement_lines in share row exclusive mode;

-- 1. One file per business and content. Which copy of an existing duplicate
--    counts is a person's decision, so stop and change nothing.
do $$
declare n integer;
begin
  select count(*) into n from (
    select 1 from settlement_files
     group by organization_id, file_hash having count(*) > 1) d;
  if n > 0 then
    raise exception 'settlement_files has % file(s) imported more than once; review them before this migration', n;
  end if;
end $$;

create unique index if not exists settlement_files_tenant_hash_key
  on settlement_files (organization_id, file_hash);

-- 2. The amount collected.
alter table payments add column if not exists collected_minor integer not null default 0;
comment on column payments.collected_minor is
  'Net cash courier statements report for this order, in the payment currency. Recomputed from settlement_lines, never incremented. Not proof of remittance.';

-- 3. Payments marked collected without enough reported cash are corrected in
--    step 5. Their old state is kept here first.
insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, before, after)
select p.organization_id, 'system', null, 'payment.collection_corrected', 'payment', p.id::text,
       jsonb_build_object('status', p.status, 'collectedAt', p.collected_at, 'amountMinor', p.amount_minor),
       jsonb_build_object('collectedMinor', s.collected, 'reason', '20261229000100_cod_partial_collection')
  from payments p
 cross join lateral (
       select coalesce(sum(sl.amount_minor), 0) as collected
         from settlement_lines sl
        where sl.organization_id = p.organization_id and sl.order_id = p.order_id
          and sl.currency = p.currency) s
 where p.method = 'cod' and p.status = 'collected'
   and (p.amount_minor <= 0 or s.collected < p.amount_minor);

-- 4. The status follows from the two amounts, whoever writes them.
create or replace function trg_payment_collection_status() returns trigger
language plpgsql set search_path = public as $$
declare was_collected_at timestamptz;
begin
  if new.method <> 'cod'
     or new.status not in ('pending', 'pending_collection', 'partially_collected', 'collected') then
    return new;  -- prepaid, failed and returned are not derived
  end if;
  if tg_op = 'UPDATE' then
    if old.status = 'collected' then was_collected_at := old.collected_at; end if;
  end if;

  if new.amount_minor > 0 and new.collected_minor >= new.amount_minor then
    new.status := 'collected';
    new.collected_at := coalesce(was_collected_at, now());
  elsif new.amount_minor > 0 and new.collected_minor > 0 then
    new.status := 'partially_collected';
    new.collected_at := null;
  else
    if new.status not in ('pending', 'pending_collection') then new.status := 'pending'; end if;
    new.collected_at := null;
  end if;
  return new;
end $$;

revoke all on function trg_payment_collection_status() from public, anon, authenticated;

drop trigger if exists trg_payment_collection_status on payments;
create trigger trg_payment_collection_status
  before insert or update of amount_minor, collected_minor, status, method on payments
  for each row execute function trg_payment_collection_status();

-- 5. Existing rows: only those with statement lines or already 'collected'.
update payments p
   set collected_minor = coalesce((
         select sum(sl.amount_minor) from settlement_lines sl
          where sl.organization_id = p.organization_id and sl.order_id = p.order_id
            and sl.currency = p.currency), 0)::integer,
       updated_at = now()
 where p.method = 'cod'
   and (p.status = 'collected'
        or exists (select 1 from settlement_lines sl
                    where sl.organization_id = p.organization_id and sl.order_id = p.order_id));
```

- **On live**, going by the brief, step 3 inserts 0 rows and step 5 changes 0 rows.
- **RLS:** no new table, so existing policies and grants apply. The trigger reads no table, so it does not need `security definer`.
- **No `check` constraint on status.** Unknown statuses in other databases would make the migration fail, and the trigger already protects the one that matters.

### Rollback

Normally roll back the **code only** and leave the schema (see section 8). To remove the schema as well:

```sql
drop trigger if exists trg_payment_collection_status on payments;
drop function if exists trg_payment_collection_status();
update payments set status = 'pending' where status = 'partially_collected';
drop index if exists settlement_files_tenant_hash_key;
alter table payments drop column if exists collected_minor;
```

No evidence is lost: the lines remain and everything can be rebuilt. This brings the bug back, so statement imports should stop until it is fixed.

## 8. Deployment order

**Migrate first, then deploy the code.** This is the repo's rule already, and migrating live needs the owner's approval.

| Combination | Result |
| --- | --- |
| Old code, new schema | Works. An import saves its lines, but payments stay as they were, because old code does not write `collected_minor`. It under-reports and never falsely says collected. A simultaneous duplicate import gets a 500 instead of "duplicate" |
| New code, old schema | **Not supported.** Imports and the screens that read `collected_minor` fail; nothing is corrupted |

If a statement was imported by old code after the migration (deploy window or code rollback), run step 5 again once new code is live. This read-only check finds such rows:

```sql
select p.organization_id, count(*)
  from payments p
 where p.method = 'cod'
   and p.collected_minor <> coalesce((select sum(sl.amount_minor) from settlement_lines sl
        where sl.organization_id = p.organization_id and sl.order_id = p.order_id
          and sl.currency = p.currency), 0)
 group by 1;
```

## 9. When the amount due changes

The status rule handles any change to `payments.amount_minor`, in either direction, at once.

**Merge obligation with `fix/audit-critical`.** `20261228000200` only moves the amount due for `pending` and `pending_collection` payments.

- **Partial:** its due would stay frozen when the order total changes. The due of a partial should keep following the total, because the cash fact now lives in `collected_minor`. Whichever branch merges second must add a small new migration that re-creates `trg_payment_follows_total()` with `'partially_collected'` in its status list. Editing `20261228000200` is only possible while it is applied nowhere.
- **Collected:** stays frozen, as that branch intends. Shopify's current total falls after a refund, and following it would turn refunds into false over-collection.
- **`20261228000300`** skips orders that have statement lines, so the two are compatible in either order.

Do not re-create that function in this migration. If this one were released first, `20261228000200` would run later and overwrite it.

## 10. What each screen and number should show

Standard expressions, for COD payments:

- **covered** = `least(greatest(p.collected_minor, 0), greatest(p.amount_minor, 0))`. Use it for "collected" next to "expected", so over-collection on one order cannot hide a shortage on another.
- **outstanding** = `greatest(p.amount_minor - greatest(p.collected_minor, 0), 0)`.
- **open** = `p.status in ('pending','pending_collection','partially_collected') and p.amount_minor > 0`.

### Required in this fix

| Consumer | Today | Change |
| --- | --- | --- |
| `kpis`, `reports`, `playbooks`, `delivery-analytics` | Full amount if status is `collected`, else 0 | Sum of covered. A partial adds only what was collected. Update `docs/kpis.md` |
| `observability/module-analytics` | Pending counts only `pending_collection`, which nothing writes | Pending = outstanding on open payments; collected = covered |
| `digest`, collected yesterday (two queries) | Full amount on `collected_at` | Sum of matched lines created that day in that currency. Partials and reversals land on their own day |
| `finance.cashPosition`, `finance.moneyChain` not-settled count, `digest` owes, `dashboard` COD, `report-library` waiting list | Any line, even fee-only, removes the order | Use open payments and sum outstanding |
| `finance.moneyChain` collected and fees | Sums lines whatever their currency; counts orders with any line | Add `sl.currency = o.currency`; count only orders with cash |
| `settlements.reconcile` | `remittedMinor` is a copy of collected | Return `null`: remittance is not recorded. No consumer was found in web, MCP or automations |
| `settlements.report` | Fee-only shows as "short"; sums across currencies | See section 11 |
| `bosta.toShip` COD to send | Full amount unless `collected` | **Outstanding** unless `collected`. Never ask the customer again for cash already reported collected |
| `crm.codOutcomes` | Counts `collected` and `failed` | Keep `collected` strict and add `partial`. A partial is neither a success nor a refusal |

### No change

- Risk, routing, recipes, exports and confirmations use the amount due or the method, not collection.
- `order-profit.ts` uses statement lines for actual fees only. It still books the full total as revenue for a partial (open question 5).

## 11. API and screen contract

**`POST /v1/settlements/import`**

- Request adds optional `repeats: "skip" | "count"`.
- Response keeps all its fields and adds `collected`, `partial`, `reopened` (was collected, now not), `overCollected`, `otherCurrency`, `noCodPayment`, `skippedRepeats`, `addedToEarlier`.
- The audit entry carries the same counts plus a bounded list of payments whose state changed, before and after.
- New errors, both saving nothing:
  - 400 `settlement-unreadable`, with row numbers
  - 409 `settlement-repeats`

  Details go in `problemParams`, which accepts short strings only (500 characters each).

**`GET /v1/settlements/report`**

- Rows read `collected_minor` instead of summing lines in every currency. The status names stay: `unpaid` (C ≤ 0, even with a fee-only line), `short`, `paid`, `over`.
- Rows add `outstandingMinor`, `overMinor`, `otherCurrencyLines`.
- The summary adds `overOrders`, `overMinor`. Totals cover the business currency only; other currencies are listed separately, not added in.

**`GET /v1/orders/:id`**: `payment` adds `collectedMinor` and `collectedAt`. The order page shows the state, the collected amount and the outstanding balance. The report covers delivered orders only, so this is where a partial on an undelivered order is visible.

**COD page text (Arabic and English)**

- "Paid by courier" and "Paid" claim remittance. Change them to "Reported collected" / «المحصّل حسب الكشف» and "Collected in full" / «محصّل بالكامل».
- "Net" becomes "Expected from courier" / «المتوقع من شركة الشحن».
- "Short" becomes "Partly collected" / «محصّل جزئيًا», with the outstanding amount.
- Add an over-collected total, and a dialog for repeats with the two choices.
- The unmatched help says to import the file again. That does nothing for the same file; correct the text.

**Code to remove:** `finance/payments/cod-service.ts` is used nowhere and overwrites the amount due with the collected amount.

## 12. Tests the design needs

- **Status, against Postgres:** each row of section 3; a direct `set status = 'collected'` does not stick; `failed` is kept; due raised and lowered; `collected_at` set, kept and cleared.
- **Import:** zero, fee-only, partial, partial then rest, over, negative after full, other currency, mixed amount and fee.
- **Parser:** unreadable amount, unknown currency, decimals in the simple format, `net` only, `net` before `amount`.
- **Repeats:** same file twice; changed hash refused, skipped, counted; repeat inside one file.
- **Concurrency:** same file twice at once; two files for one order at once; two overlapping re-exports at once.
- **Tenancy:** same tracking number and same file in two businesses.
- **Migration:** a `collected` row with too little evidence is corrected and audited; duplicate files stop it.
- **Existing tests that must change:** `kpis.test.ts` inserts a `collected` payment directly, and `finance.integration.test.ts` inserts lines directly. Both need `collected_minor`.

## 13. A real remittance ledger later

A later design can add `courier_remittances` (bank transfer, date, amount) and link transfers to statement files. This design does not block it: `payments` never says remitted, `settlement_lines` stays the per-parcel record, and expected remittance is already `amounts − deductions` per file. `collected_minor` can later be recomputed from a wider ledger by changing one function.

## 14. Rejected alternatives

| Option | Why not |
| --- | --- |
| 1. Code only, partial derived from lines | Every reader needs its own sum and rule, old code can still write a false `collected`, and a change in the amount due is missed |
| 3. Trigger on `settlement_lines` that recomputes | Runs once per line and locks payments in file order, so overlapping imports can deadlock. The import would do hidden work, and it still needs a second trigger for the amount due |
| 4. Full collections ledger | `settlement_lines` already is an append-only record of reported cash. A second one adds a copy to reconcile, with no live data to justify it |
| Incrementing `collected_minor` | A retry or a race double counts, and an error cannot be rebuilt |
| `check` constraint instead of the trigger | A change in the amount due would fail the order edit itself |
| Dropping repeated lines automatically | Can hide real cash |
| Counting repeats with only a warning | Can produce a false `collected`, which is this bug |
| Saving unreadable amounts as 0 with a warning | The file's hash then blocks importing it again |

## 15. Open business questions

| # | Question | Safe default |
| --- | --- | --- |
| 1 | In Bosta's export, is "COD" the cash collected or the amount to collect? | Treated as collected, as today. **Confirm with a real file before the first live import**: if it is the amount to collect, unpaid parcels would read as collected |
| 2 | Is the statement amount before fees? | Yes. If it were after fees, payments would read partial, not falsely full |
| 3 | Do couriers send revised or cumulative totals? | Lines add up; parcels with earlier cash are flagged |
| 4 | May someone accept a shortage and close it? | No. It stays partial; a write-off is a separate, later decision |
| 5 | Does a partial reduce an order's revenue? | No change; only collected money shows the shortage |
| 6 | What happens to over-collected cash? | Shown, nothing automatic |
| 7 | Should a second parcel ask only for the outstanding balance? | Yes |
| 8 | Should a small difference count as full? | No tolerance |

## 16. Found nearby, for the orchestrator to schedule

- **P1, permission:** the import route needs only `reports:read`, a read scope. The database stops members without `payments:record`, but only signed-in users are bound to RLS (`bindUser` has one caller), so an API key with `reports:read` appears able to change collections. `finance:write` fits better. It could break an existing key, so check first.
- **P1, scorecards:** carrier cost sums `amount_minor`, the customer's cash, from one arbitrary line. It should sum `deduction_minor`.
- **P2:** no way to match a stored unmatched line later. When built, it must run the repeat check first.
- **P2:** an unknown deduction type drops the fee silently.
- **P2:** KPIs and daily reports add amounts across currencies.
