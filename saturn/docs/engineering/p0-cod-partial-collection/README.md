# P0-2: COD partial collection integrity

**Status, 2026-12-29:** implemented, reviewed and verified on local databases. Committed on the local branch `fix/p0-cod-partial-collection` only: not pushed, not deployed, and its migration has not been run on the live database.

## Mission

An order paid 300 of 500 in cash was marked `collected` in full, because any courier statement line that matched an order did that: a part payment, another currency, or only a fee. A COD payment may be `collected` only when the statements report at least the amount due, in the payment's currency.

## Outcome

- `payments.collected_minor` holds the cash the statements report. It is recomputed from `settlement_lines`, never incremented.
- The database decides the status from the two amounts: `pending`, `partially_collected` or `collected`. No app code sets it.
- Courier fees are never cash. Another currency is saved and shown, never counted.
- An unreadable file is refused whole. Cash or a fee that may be counted twice needs a person's decision.
- Screens and reports show what is collected and what is outstanding. "Collected" means the courier **reported** it; SATURN does not record the courier's transfers to the business.

**Amount due** = `payments.amount_minor` = the order's total, including discount and shipping. That needs the base branch `review/currency-pricing`.

## Scope

In: statement import, payment status, every reader of COD money, the COD and order pages, one additive migration (`20261229000100_cod_partial_collection.sql`): it adds a column, an index and a trigger, replaces one function, removes no data, and recomputes the status of COD payments that have statement lines or are already `collected`.
Out: courier remittance records, currency conversion, pricing, profit rules.

## Production release blockers

**Do not import a real courier statement in production until both are closed.**

1. **What Bosta's "COD" column means.** SATURN reads it as cash collected, before fees. If it is the cash *to collect*, unpaid parcels would read as `collected`. Needs a real Bosta statement or Bosta's written answer. Not verified.
2. **Malformed comma files.** A row with an unquoted `1,900` that also lacks its last cell has the right number of cells, so it can't be told apart from a valid row. Example: columns `Tracking,Shipping Fees,COD,Notes`, row `T1,1,900,300` reads as 900 cash instead of 300, which can end as a false `collected`. Needs a real export that shows amounts are quoted or have no thousands comma, or a stricter import rule.

## Other limitations

| Severity | Limitation |
| --- | --- |
| P2 | A corrected amount can't be entered. "Skip" keeps the first figure; "Count as new" adds the two |
| P2 | A file with an `Amount` column is read as SATURN's own format, in piastres. Whole pounds there read 100 times too small: partial, not falsely collected |
| P2, older | Two pairs of older test files interfere. A plain full run sometimes fails on them (`sync-stale-runs`; `connections` with `currency-new-records`). All tests pass when `sync-stale-runs` and `currency-new-records` run apart. This can block CI |
| P2, older, separate | Profit counts a refused, closed order as revenue |
| P3 | The import's audit entry is written just after the import is saved, not together with it |
| P3 | Deleting statement lines or changing a payment's currency by hand in the database does not refresh the collected amount |
| P3 | Daily `reconcile()` counts pound lines matched to an order in another currency |
| P3 | The order page shows an outstanding amount on cancelled and returned orders |

## Documents

| File | Content |
| --- | --- |
| `INVESTIGATION_REPORT.md` | Root cause, every writer and reader |
| `DOMAIN_DESIGN.md` | The design |
| `DESIGN_REVIEW.md` | Decisions, rounds 1 to 4. The latest round wins |
| `IMPLEMENTATION_REPORT.md` | What changed, **release steps, rollback** |
| `INDEPENDENT_REVIEW.md` | Findings and their state |
| `VERIFICATION_REPORT.md` | Commands, counts, coverage of the 18 scenarios |
| `EVIDENCE_LEDGER.md` | Each important claim and its proof |
