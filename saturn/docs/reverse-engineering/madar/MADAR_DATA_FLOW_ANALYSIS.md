# Madar: how data moves

Visible behaviour and guides only; servers, queues and code are UNKNOWN. Labels: [MADAR_SYSTEM_DISCOVERY.md](MADAR_SYSTEM_DISCOVERY.md). Guides: `https://getmadar.net/en/documents/<name>`.

## Order in, parcel out, money back

```mermaid
flowchart LR
  S[Store webhook] --> C{Can it be made?}
  C -- no --> H[Held with a reason]
  H -- fix and retry --> C
  C -- yes --> N[New order]
  N --> D[Duplicate check] --> A[Caller assigned] --> K[Confirmed]
  K --> T[Courier account: shipment and tracking] --> P[Print, scan, pack]
  P --> O[Outgoing file: stock falls] --> X[Courier webhook]
  X --> V[Delivered]
  O --> R[Return scan: condition, cause] --> B[Return file: good items restocked]
  V --> U[Uncollected] --> M[Net and fee entered] --> Z[Cash box] --> Q[Month close]
```

GUIDE throughout; no step was seen running.

## Who decides each fact

| Fact | Madar's source | SATURN's source | Note |
| --- | --- | --- | --- |
| Order exists | Store webhook only. If it is missing, the guide says to check the setup | Webhook **and** hourly sync and history import | SATURN recovers from a lost webhook by itself |
| Order status before the warehouse | Team, customer, automation | Same, plus Shopify within limits | – |
| Order status after handover | Scans, courier; people may still change it | Courier, people, and today also a Shopify "fulfilled" signal | SATURN needs the guard below |
| Delivered | Courier webhook, for the account that owns the shipment | Bosta sync and webhook, for a linked shipment | – |
| Other courier results | Update the shipment only | Update the shipment and walk the order along allowed steps | SATURN tells more |
| Stock | Madar's own count; not sent to stores for now | Two-way with Shopify | SATURN's lead |
| Cost | Weighted average from accepted purchases | Typed, imported, or from Shopify | Madar's is more automatic |
| Money | A person or an Excel file | Courier statement lines | See [workflow W6](MADAR_WORKFLOW_CATALOG.md) |

## When stock moves

| Moment | Madar | SATURN |
| --- | --- | --- |
| Order confirmed | Reserved, or deducted if that setting is chosen | Reserved when the order is checked |
| Parcel handed over | Shelf and reservation both fall (default) | On a person's or Bosta's `shipped` (`lifecycle-service.ts`, `fulfillForOrder`) |
| Purchase accepted | Rises at once | Goods wait in quarantine; a scan of SKU and shelf makes them sellable |
| Return file saved | The restock quantity rises | Only through a step that no screen uses |
| Order cancelled | Reservation freed | Reservation freed |

### A SATURN problem found while comparing: waiting goods lower sellable stock

**CONFIRMED by reading, not run. P1.** Receiving writes only `quarantined +n` and never `on_hand +n` (`C/inventory/receiving/service.ts:162-176`). Sellable stock is worked out as on hand **minus** reserved, quarantined and damaged (`C/inventory/stock/pg-store.ts`, `lockAvailable`; `C/catalog/availability/service.ts:17`).

> Example: 10 on the shelf, 20 arrive. Until they are shelved, the sum is 10 − 20 = **−10** instead of 10. Screens that stop at zero show 0, and new orders can fail the stock check.

- It returns to normal when the goods are released to a shelf.
- Units received as **damaged** never leave the `damaged` bucket and were never on hand, so they lower sellable stock **for good**. The purchase-order route does not send a damaged count, so this needs the receipts API.
- It is the same mistake as `discard` in returns (F3 in `docs/product/UX_AND_MODULE_GAP_ANALYSIS.md`, which also points at receiving).
- Tests check the buckets one at a time, so none catches it (`tests/purchasing-receive.integration.test.ts:104-115`).
- *Fix:* decide one meaning for the buckets. Either on hand includes everything on the premises (then receiving also adds to it, and release only lowers quarantine), or the other buckets stand apart (then they are not subtracted). **Do not patch one place.** The factory's hold uses the same bucket, and on-hand changes at Shopify locations are sent to the store.
- How often it happens live is UNKNOWN: it needs a read-only count of non-zero `quarantined` and `damaged` balances.

A second, smaller risk on the same route: the purchase line is counted first and the goods are booked in a separate step (`C/inventory/purchase-orders/routes.ts:199-214`). If the second step fails, the order says "received" and the stock never arrives. P2; put both in one transaction.

## Settings that change the flow

| Setting (GUIDE `settings`) | Effect | Risk |
| --- | --- | --- |
| Through the warehouse, or straight to shipping | Hides packing; printing makes orders ready | Changes orders already in progress; the guide advises a quiet moment |
| Deduct stock at confirmation or shipping | Moves the moment stock falls | Two rules in one history (INFERRED) |
| Automatic dispatch at a chosen status | Makes the shipment without a person | A wrong address goes out |
| Four store switches: order status and payment status, in and out | Limits updates | Missed changes are never caught up |

**For SATURN:** avoid switches that change what a stock movement means. One rule, always.

## Failures and repair

| Failure | Madar | SATURN | Better |
| --- | --- | --- | --- |
| Order cannot be imported | Held; a person fixes and retries | 8 webhook tries, 10 import tries, placeholder for an unknown SKU | SATURN to recover, Madar to show staff |
| Same order sent twice | Ignored | Ignored by event ID and order link | Equal |
| Courier timeout | A person checks first | Hold 30 minutes, then reuse or resend | SATURN |
| Courier refuses | No local shipment; order free to try again | Request record marked failed; can be sent again | Equal |
| Some products fail in a sync | Partly successful; retry the failed ones; reason per item | Per-edit queue with reasons and retry | Equal; Madar shows both values |
| Bad sync | Undo by difference | None | Madar, if it works |
| Import interrupted | Not resumed; start again | Continues from where it stopped | SATURN |
| Plan or wallet used up | New orders wait | Not relevant | – |
| Late or missed schedule | 60 minutes of grace, then a message | Timers run again; no message | Take the message |
| Blocked status change | Own branch, with current status, wanted status and reason | Shopify change is applied or skipped without telling anyone | Madar |

## Limits stated by Madar

500 orders in one status sync; 200 in one delete; 90 days of item detail in sync history; 20 API calls in a burst per key and 40 per account. Speed and volume are UNKNOWN.

## Lessons for SATURN's integrations

| # | Lesson | Label | Use |
| --- | --- | --- | --- |
| D1 | Check a protected status **when the change is applied**, not when it was planned | GUIDE | Same idea as `expectedFrom` in lifecycle finding F4. This release |
| D2 | When a change is refused, record current status, wanted status and why | GUIDE | One exception instead of silence. This release |
| D3 | A shipment keeps its account for life | GUIDE | Needed before a second courier or account |
| D4 | A sync result belongs to an item, with a plain error type | GUIDE | Sync history by item (P2) |
| D5 | Undo by difference, never by writing the old number back | GUIDE | Only way to undo stock safely (P3) |
| D6 | An uncertain result is its own state | GUIDE | SATURN already does this for Bosta requests |
