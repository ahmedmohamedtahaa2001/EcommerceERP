# Design review: orchestrator decisions

The design in `DOMAIN_DESIGN.md` is **approved** with the decisions below. Where they differ, these win.

1. **Base.** The branch now starts from `review/currency-pricing` (`fe7a40be86`), which contains `fix/audit-critical`. The canonical COD amount due is `payments.amount_minor`, saved from the order total (items − discount + shipping). It must not ship without that base: with the old due, orders paid in full would look partial.
2. **The merge obligation is settled here.** Migration `20261229000100_cod_partial_collection.sql` re-creates `trg_payment_follows_total()` with `'partially_collected'` added to its status list, nothing else changed. A `collected` payment stays frozen.
3. **Import permission becomes `finance:write`** (P1). Update OpenAPI and `docs/api/scopes.md`. Effect: an API key with only `reports:read` can no longer import statements.
4. **Carrier scorecard cost** sums `deduction_minor`, not the customer's cash (P1).
5. **Remove** the unused `finance/payments/cod-service.ts`.
6. **Order profit** (`order-profit.ts`), match-later of unmatched lines, cross-currency KPIs and write-offs are out of scope.
7. **Module boundary for tests**
   - `finance/settlements/service.ts`: `importFile(tenantId, { content, carrier, repeats?: "skip" | "count" })`. The result keeps its current fields and adds numbers `collected`, `partial`, `reopened`, `overCollected`, `otherCurrency`, `noCodPayment`, `skippedRepeats`, `addedToEarlier`.
     - `collected` / `partial`: orders touched by this file whose payment is now in that state.
   - Refusals throw `SettlementError` with `statusCode` 400 and `code` `settlement-unreadable`, or 409 and `settlement-repeats`. Nothing is saved.
   - `finance/settlements/collections.ts` exports `recomputeCollections(client, tenantId, orderIds)`.
   - `csvSettlementParser(carrier).parse(content)` still returns `null` for a file it does not know, and throws the 400 `SettlementError` for unreadable rows.
   - `report()` rows add `outstandingMinor`, `overMinor`, `otherCurrencyLines`; the summary adds `overOrders`, `overMinor`.
   - `reconcile()` returns `remittedMinor: null`.

---

# Round 2: decisions on the independent review

Numbers refer to `INDEPENDENT_REVIEW.md`. These win over everything above.

| # | Severity | Decision |
| --- | --- | --- |
| 1 | P0 | `trg_payment_follows_total`: `pending`, `pending_collection` and `partially_collected` follow the total both ways. `collected` follows it **only when the new total is higher** than the due. A refund that lowers the total still changes nothing |
| 2 | P0 | Repeats and earlier cash are found by **matched order id**, not by tracking text |
| 3 | P0 | One delimiter per file, taken from the header (outside quotes; the most frequent of tab, `;`, `,`). Extra trailing cells are accepted only if they are empty and every non-blank row has the same number of them |
| 10 | raised to **P0** | Cash for an order that already has cash from an **earlier file** needs a person's decision, whatever the amount. See below |
| 4 | P1 | "Owed", "not settled" and `report()` count `closed` only if the order was never `returned_to_sender` (`closed` is reachable only from `delivered` or `returned_to_sender`). One shared SQL expression |
| 5 | P2 | The migration raises a **warning** with the number of COD payments that have statement lines and a due different from the order total. It does not change them |
| 6 | P2 | Release step: pause imports during the deploy, or rerun the recompute afterwards. Documented with the exact SQL |
| 7 | P2 | Module analytics "pending" leaves out cancelled and returned_to_sender orders, and closed ones that were refused |
| 8 | P2 | `جنيه`, `ج.م`, `LE`, `L.E.` in a currency column mean EGP |
| 9 | P2 | A row that ends before a column the parser uses is unreadable |
| 11 | P2 | An unknown deduction type with a fee is stored as `other`; the fee is never dropped |
| new | P2 | A row with an amount or fee but no tracking number is not imported (it may be a totals row) but is **counted**: `rowsWithoutTracking`, shown as a warning |
| 12 | P3 | Fees come only from files of that carrier |
| 13 | P3 | No cap on the payments listed in the audit entry |
| 15 | P3 | An overflow is refused with a 400 `settlement-unreadable`-style message, not a generic one |
| 17 | P3 | `report()` leaves out orders with zero due and no cash |
| 18 | P3 | `lock_timeout` in the migration |
| 14, 16 | P3 | Not changed; documented as known limits |

## The repeat question, extended

A line needs a decision when its order is matched and either:

- **identical:** same order, amount, currency, fee type and fee as a line of an earlier file, or as an earlier line of this file (as before); or
- **added cash:** a positive amount for an order that already has a positive amount, in the same currency, from an **earlier file**.

Negative lines are never "added cash": they can only lower the collected amount.

- No choice: 409 `settlement-repeats`, nothing saved. Params: `count` (all such lines), `identical`, `added`, `tracking`.
- `skip`: leaves out all such lines. `count`: counts them all as separate collections.
- `skippedRepeats` counts both kinds. `addedToEarlier` stays, for `count`.
- The dialog explains both: the same statement again or a corrected amount → skip; a second real collection → count. A corrected amount cannot be entered yet: skip keeps the first figure, and the skipped amounts are in the audit entry.

---

# Round 3: decisions on the implementation report

These win over everything above.

1. **Comma files (tightens round 2, finding 3):** a row with more cells than the header is unreadable, even when the extra cells are empty. The file is refused and the rows are named. Empty extra cells stay allowed only in semicolon and tab files, when every non-blank row has the same number of them.
   - **Residual limit:** an unquoted `1,900` in a row that also omits its last column has as many cells as a valid row and cannot be told apart from one.
2. **Reopened payments:** when a reversal reopens a collected payment, its amount due catches up with the order total. Approved as implemented in `settlements/collections.ts`.

---

# Round 4: decisions on the second review

| Finding | Severity | Decision |
| --- | --- | --- |
| Two amounts for one order in the same file (300 and 500 on due 700) became `collected` unasked | raised to **P0** | "Added cash" also covers a positive amount for an order that already has a positive amount, in the same currency, on an **earlier line of the same file**. The first line is kept; the later ones need the decision |
| A corrected fee is added to the old one, even with `skip`; a fee-only file is never questioned | P2 | "Added fee": a fee for an order that already has a fee of the same type, in the same currency, from an **earlier file** needs the same decision. Fees repeated within one file are not questioned (two parcels), unless identical as before. It never changes a payment's status |
| Rollback cannot be undone by migrating | P2 | The rollback also deletes this migration's row from the migration ledger |
| "Reversals never ask" | P3 | Corrected wording: an identical reversal does ask |
| An order with a second payment does not follow its total | P3 | Pre-existing and not reachable through the app; documented |
| Profit counts a refused, closed order as revenue (found in the browser check) | Separate, pre-existing | Not changed here: it is profit, not collection. Reported to the owner |
