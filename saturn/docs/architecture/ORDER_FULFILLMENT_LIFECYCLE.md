# Order, shipment and return lifecycle: findings and design

Date: 2026-12-29. Status: **design, nothing here is implemented yet.**

Code read: branch `fix/p0-cod-partial-collection` (32c0ee1704). `order-sync.ts` is identical on live `main` (12933ba301). `C/` = `apps/api/src/contexts/`, `SH/` = `C/integration/integrations/shopify/`, `BO/` = `C/integration/integrations/bosta/`.

**How this was checked:** by reading code and migrations. No test was run, and no live system, Shopify or Bosta was called. CONFIRMED means "the code does this". Live counts come from the Lead's brief.

## 1. Summary

- Shopify's word "fulfilled" moves a SATURN order to `shipped`. Money, boards and messages then treat it as a parcel the courier holds. That is why 71 old orders show 74,715 EGP "with the courier".
- **Recommendation (Design A):** keep the existing statuses. Work out "the courier has it" from the linked shipment, never from the order status. Open one exception while the link is missing, and close it when the shipment is linked.
- No new order status and no placeholder shipments. Nothing extra is sent to Shopify.
- Returns still have the P0-1 bug on every branch read, including the QA branch. Refused parcels have no route to inspection at all.
- Two further faults should ship with this work: a refused order that is closed is reported to Shopify as **delivered** (F3), and a Shopify update can overwrite a newer SATURN status (F4).

## 2. Four facts to keep apart

| Fact | Where it lives today | Who may change it |
| --- | --- | --- |
| Order status: where the order is in SATURN's process | `orders.status`, `packages/domain/src/order-state-machine.ts` | People; courier updates; Shopify within limits |
| External fulfilment signal: what the store says | `shopify_order_imports.shopify_status`, `tracking_number`, `tracking_company` | Shopify sync only |
| Shipment: a parcel SATURN knows, and its courier status | `shipments`, `shipment_events` | Creation in SATURN, or a match with a real courier record |
| Money: collected, and later settled | `payments`, `settlement_lines` | Courier statements and finance users |

A tracking number saved from Shopify is a **claim**. It becomes a shipment only when the courier confirms it. Creating a shipment, knowing its tracking number, and its delivery status are three separate steps.

## 3. How it works today

| Trigger | Code | Order | Stock |
| --- | --- | --- | --- |
| Shopify import or webhook sync | `SH/order-backfill.ts` `processPage` → `SH/order-sync.ts:188-200` | `orders.updateStatus` directly, past the state machine and its shipment check | `releaseForOrder`: reservation freed, on-hand unchanged; the stock sync then copies Shopify's stock |
| Person | `C/sales/orders/routes.ts:40` → `lifecycle-service.ts` | State machine; `label_created` needs a shipment row (`:99-101`) | On `shipped`, `fulfillForOrder` takes units off on-hand |
| "Send to Bosta" | `BO/service.ts:216-340` | Shipment row, then `allocated`, then `label_created` | None |
| Bosta sync, webhook, or manual link | `BO/service.ts` `apply` (`:572`) | Walks the allowed steps with `pathTo` | As for a person |
| Status sent to Shopify | `order-sync.ts` `push` | Person's change through the queue, or the `order-status` step for stores in `SHOPIFY_WRITE_SHOPS` | - |

**Echo and push.** `pushTarget` sends `fulfilled` for `shipped`, `out_for_delivery` and `returned_to_sender`. Nothing is sent when Shopify already says the same (`push`, `shopifyNow === target`). The queue trigger fires only for events whose actor is a user (`20261210000500…sql:70-81`), so a Bosta-driven change on a normal store sends nothing.

## 4. Findings

### P0

**F1. A Shopify signal is counted as courier cash. CONFIRMED.**
`pullDecision` returns `shipped` for `fulfilled` (`order-sync.ts:103`). `cashPosition` adds every COD order in `label_created` or `shipped` (`C/finance/finance/service.ts:275-276`) without looking at `shipments`.
*Fix:* section 6. *Tests:* L1, L4, L13.

**F2. Finishing a return can move no stock, and the restock route is unsafe. CONFIRMED** (the earlier audit's P0-1, still true). See section 8. *Tests:* R1-R10.

### P1

**F3. Closing a refused order tells Shopify it was delivered. CONFIRMED.**
`pushTarget("closed")` is always `delivered` (`order-sync.ts:112`), but `closed` is also reached from `returned_to_sender`. A person closing a refused order queues the push. Neither `fulfilled` nor `returned` on the Shopify side stops it, so `markDelivered` runs. This writes a false result to the real store.
*Fix:* treat `closed` as delivered only when the order never passed `returned_to_sender`, the same rule as `orderHandedOver` in `C/finance/payments/collection-sql.ts`. **Must ship before or with refused-parcel returns, which close such orders.** *Test:* L17.

**F4. A Shopify update can overwrite a newer status. CONFIRMED by reading (a race).**
`applyPull` reads the status, decides, then calls `updateStatus` in another transaction. `updateStatus` (`C/sales/orders/pg-store.ts:657`) locks the row but only checks "already the same". If Bosta moves the order to `delivered` in between, Shopify's `shipped` replaces it. The Shopify sync and Bosta use different locks (`wiring.ts:448-456`). `lifecycle.transition` has the same gap.
*Fix:* optional `expectedFrom` on `updateStatus`; return `false` and write nothing when the status has moved. *Test:* L14.

**F5. The order can stay behind its shipment for good. CONFIRMED.**
`apply` returns early when the last recorded courier state is the same (`BO/service.ts:583`), before it looks at the order. `pathTo` gives no steps from `pending` or `delivered`, and nobody is told. So:

- a `pending` order whose parcel is delivered stays `pending`, also after someone confirms it;
- if the process stops between saving the event and moving the order, the retry does nothing.

*Fix:* separate "is this event new?" from "is the order level with its shipment?", and always do the second. If no step is possible, open an exception. *Tests:* L15, L16, L18.

**F6. A failed attempt reported by Shopify becomes a final refusal. CONFIRMED in code; how often it happens is UNKNOWN.**
`FAILURE` and `NOT_DELIVERED` move the order to `returned_to_sender` (`:98-101`), even when a linked Bosta shipment is still travelling. If Bosta then delivers, there is no step out of `returned_to_sender`. The order stays refused, and its cash is left out of what the courier owes.
*Fix:* with a linked shipment that is not final, record Shopify's signal but do not move the order. *Test:* L19.

**F7. A cancelled Bosta delivery blocks a new one, and reports success. CONFIRMED.**
`toShip` takes the newest tracking number whatever its status (`BO/service.ts:187`). `createDeliveries` answers `ok: true` when there is one (`:243`), `createOne` does the same (`:269`), and the saved request is reused.
*Fix:* ignore shipments with status `cancelled` in all three and in `hasShipment`; add the shipment sequence to the request key. *Test:* L11b.

**F8. Automatic messages can be sent for steps that never happened. CONFIRMED in code; recipes are off by default.**
`C/automation/recipes/service.ts:189-193` picks events by status and date only, and ignores `metadata.implied`. A first link to an already delivered parcel can send "confirmed", "shipped" and "have the cash ready" together. A Shopify-only `shipped` sends "Tracking number: —". `apply` uses `delivery.updatedAt ?? new Date()`, so an old parcel with a recent Bosta change could look like today's.
*Fix:* skip implied events; `order_shipped` needs a linked tracking number; historical links use the timeline date of the state. **Needed before any historical linking.** *Test:* L20.

### P2 and P3

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| F9 (P2) | Orders shipped in Shopify free the reservation but never lower on-hand at a warehouse that is **not** a Shopify location. Stock there stays too high | `order-sync.ts:194-200` | Later: release at `SHOPIFY-` locations, fulfil elsewhere. Needs its own stock-sync tests |
| F10 (P2) | Exchanges credit the selling price but charge the average **purchase cost**, record nothing when no return is open, and never reserve the replacement. No screen calls this | `returns/exchange-service.ts:104-150` | Keep off the screen; redesign later |
| F11 (P2) | A reserved exchange replacement is never shipped or released | `returns/service.ts` `reserveExchange`; no other use of `RETURN_EXCHANGE_RESERVE` | Later, with F10 |
| F12 (P2) | `POST /v1/shipments` always calls the same Bosta adapter but saves whatever carrier name the caller gives. It checks neither order nor status | `shipments/service.ts:29-44` | Refuse a carrier that is not the adapter's; require a shippable order |
| F13 (P2) | After an unclear answer from Bosta, SATURN waits 30 minutes and may send again, assuming the sync would have found the parcel. It does not check that a sync succeeded | `BO/create-guard.ts:18-33` | Send again only after a successful Bosta sync later than the request |
| F14 (P2) | The carrier webhook service applies late updates, and only `carrier_accepted` moves the order | `shipments/service.ts` `applyCarrierStatus` | Use `mayChangeStatus` and the same align step when another carrier goes live |
| F15 (P3) | Manual linking does not take the Bosta lock, so it can collide with a sync. Unique indexes prevent a second row, but the person sees an error | `BO/service.ts:678` | Run `trackOrder` under `tenantLock` |
| F16 (P3) | The courier filter "none" is labelled "Not shipped yet", although it means "no courier known" | `apps/web/src/pages/orders/i18n.ts:401` | Rename |

**Already right, keep it:** a failed Bosta creation leaves the order where it was and creates no shipment row. Tracking numbers are unique per business, as is each shipment's sequence within its order. `mayChangeStatus` keeps late updates as history only. A list of shipped orders with no tracking already exists: `ordersWithoutDelivery` (`BO/service.ts:818`), shown in `MatchingPanel.tsx`.

## 5. Designs compared

- **A. Keep `shipped`, work out custody from the shipment, open an exception.**
- **B. Do not move the order on `fulfilled`;** it stays `pending` with a flag.
- **C. Create an "unconfirmed" shipment** from Shopify's number.

| Question | A | B | C |
| --- | --- | --- | --- |
| Sent to Shopify | Nothing: both sides are `fulfilled` | Nothing by itself. A person cancelling makes a push that always fails ("already fulfilled", `order-sync.ts:266`) | Nothing at first |
| Editing | Items locked, as today | **Items and address of a parcel already sent stay editable, and edits go to Shopify** (`edit-service.ts`) | As today |
| Second parcel | Not possible: `toShip` lists `confirmed`, `allocated`, `label_created` | **Possible:** validate → confirm → "Send to Bosta" | Not possible |
| Stock and reservations | As today | Validating reserves units Shopify has already removed | As today |
| Importing again | Same status, one exception | Flag must be recomputed each time | Must not recreate or duplicate rows |
| Ships by hand, no courier linked | Works; shown as "no courier link", no exception | Orders never finish | Needs an invented carrier; no number means no row |
| Webhook or later link | Finds no shipment, creates the real one, closes the exception | `pathTo` cannot leave `pending` | Must upgrade the placeholder; Shopify's number may be wrong, and it holds the unique tracking number |
| The 71 | Figure corrected at once, no order data changed | Needs a mass move back to `pending`, which joins 4,122 pending orders | 70 invented rows; #5690 not covered |
| Readers to change | Those that mean "the courier has it" (section 6.3) | Almost none in money, but confirmation, digest and SLA screens fill with sent orders | Every reader of `shipments`: KPIs, analytics, `hasShipment`, courier filter |
| Rule 4, no evidence means no cash | Holds by construction | Holds | **Broken** wherever one reader forgets the "unconfirmed" flag |

**Choose A.** B risks a second real parcel. C stores a guess in the table that is meant to be the evidence. A's cost is that raw `shipped` alone no longer means "with the courier", so the label must say so. The useful part of C, looking the number up at Bosta, is kept in 6.2.

## 6. The recommended design

### 6.1 Custody, worked out and never stored

| Custody | Condition | Counts as courier cash? |
| --- | --- | --- |
| `none` | Order before `label_created`, or cancelled, and no live shipment | No |
| `label` | Linked shipment still `label_created` | No, the parcel is still here. Shown as "ready to hand over" |
| `with_courier` | Order `shipped` or `out_for_delivery`, **and** a linked shipment in `carrier_accepted`, `in_transit`, `arrived_hub`, `out_for_delivery` or `delivery_exception` | Yes, as cash **to be collected** |
| `unconfirmed` | Order `shipped` or `out_for_delivery`, and no shipment other than cancelled ones | **No.** Shown on its own line |
| `finished` | Order and shipment agree on delivered or returned | Delivered: owed until a statement reports it |
| `conflict` | Order and shipment disagree on the final result, or the order has not been confirmed while a parcel moves | No, until a person decides |

- Pure function `courierCustody({ orderStatus, shipmentStatuses })` in `packages/domain/src/courier-custody.ts`.
- The same rule as SQL in `C/sales/orders/custody-sql.ts`: `hasLiveShipment(o)`, `withCourier(o)`, `custodyUnconfirmed(o)`. `finance`, `fulfillment` and `integration` may import `sales`. `analytics` may not, so it uses the version `finance` exposes.
- A lost parcel (`lost_claim_required`) is not cash to be collected. It is a claim.
- Row security: `shipments` can be read with `orders:read`, which the finance role has, so the figure does not silently become 0 for finance users.

### 6.2 Linking by the number Shopify saved

In `BO/service.ts`, matching becomes:

1. existing shipment with this tracking number;
2. **new** `orderForShopifyTracking`: exactly one import row with this tracking number;
3. `orderForReference`;
4. `orderForReceiver`.

Use the same order in `syncUnlocked`, `applyWebhookUnlocked` and `matchPage`.

Also add `linkByShopifyTracking(tenantId, limit)`, which runs after the list pages. For orders with a saved number, no live shipment and an empty or Bosta `tracking_company`, it calls the existing `getDelivery(number)`. This does not depend on the broken paging. That Bosta still returns 2025 deliveries by number is **UNKNOWN**; test with one.

| Bosta's answer | Action |
| --- | --- |
| Found; reference names this order, or is empty | Link and align |
| Found; reference names nothing SATURN knows, and phone or COD total agrees | Link; note the difference |
| Found; reference names **another** order, or two orders hold this number | Do not link. Exception `SHIPMENT_MATCH_CONFLICT` |
| Not found | Save `not_found`; ask again at most once a week |
| Error or rate limit | Save nothing as an answer; try on the next run |

Never link to a cancelled order automatically (today `orderForReference` can). Open an exception.

### 6.3 Files to change

| File | Function | Change |
| --- | --- | --- |
| `packages/domain/src/courier-custody.ts` (new) | `courierCustody` | Rule in 6.1 |
| `C/sales/orders/custody-sql.ts` (new) | SQL helpers | Rule in 6.1 |
| `C/finance/finance/service.ts` | `cashPosition` | "With courier" and "out for delivery" require `withCourier`; add `unconfirmedMinor` and `unconfirmedOrders`. In "owes", leave out conflicts |
| `SH/order-sync.ts` | `pullDecision(status, shopify, shipment)` | See 6.4 |
| `SH/order-sync.ts` | `applyPull`, `push`, `pushTarget` | `expectedFrom` (F4); closed after refusal is not delivered (F3) |
| `C/sales/orders/pg-store.ts` | `updateStatus` | `expectedFrom`; returns whether it changed anything |
| `C/sales/orders/lifecycle-service.ts` | `transition` | Pass `expectedFrom`; move stock only if the status changed |
| `C/sales/orders/pg-exception-store.ts` | `openOnce` (new) | See 6.5 |
| `C/fulfillment/shipments/link-check.ts` (new) | `checkShipmentLinks(tenantId, orderId?)` | See 6.5 |
| `C/integration/sync/sync-service.ts` | `deliveries` step | Run the check after `bosta.sync` succeeds |
| `BO/service.ts` | matching, `apply`, `toShip`, `createOne`, `trackOrder` | 6.2, F5, F7, F15; run the check for the order after linking |
| `wiring.ts` | `hasShipment` | Ignore cancelled shipments |
| `C/automation/recipes/service.ts` | `due` | F8 |
| `C/fulfillment/fulfillment/service.ts` | `CLOCKS_SQL`, `board` | Unconfirmed orders get their own lane, and leave the delivery SLA, where the 71 are permanently late |
| Web: `MoneyPage`, order list, `OrderProgress`, `OrderShippingCard`, `MatchingPanel`, `ExceptionsPage` | - | Label "Fulfilled in Shopify, courier not confirmed"; show Shopify's number as a claim, with "Check at Bosta"; new reason texts in Arabic and English |

**Readers that can stay as they are:** customer order counts, sales (`NOT_SOLD`), refusal rates, delivery analytics and KPIs (built from `shipments`), the public tracking page, `RETURNABLE_STATES`. **Check later:** `platform/observability/module-analytics.ts:145-160` sums pending COD over all open orders. It is labelled "still to collect", not "with the courier", so it is wide but not this bug.

### 6.4 What a Shopify signal may do

| Shopify says | No live shipment | Live shipment, not final | Final shipment |
| --- | --- | --- | --- |
| `fulfilled` | Pre-ship order → `shipped`, custody `unconfirmed` | Pre-ship order → `shipped`; custody follows the shipment | No change |
| `delivered` | → `delivered`, courier link missing | → `delivered`, as today | Agrees: none. Shipment returned: no change + `DELIVERY_RESULT_CONFLICT` |
| `returned` | → `returned_to_sender`, as today | **No change**; the courier decides | Agrees: none. Shipment delivered: no change + conflict |
| `cancelled` | As today | As today: exception after dispatch | As today |

When the order is already `returned_to_sender` or `delivered` and the other side later says the opposite, open `DELIVERY_RESULT_CONFLICT` instead of ignoring it.

### 6.5 Exceptions

They use the existing `exceptions` table, screen and SLA.

| Code | Opened when | Closed when |
| --- | --- | --- |
| `SHIPMENT_NOT_LINKED` | Order `shipped` or `out_for_delivery`, Shopify says fulfilled, no live shipment, and the business has an active courier connection | A live shipment is linked, the order leaves those statuses, or a person resolves it |
| `SHIPMENT_MATCH_CONFLICT` | Section 6.2 | Linked, or resolved by a person |
| `SHIPMENT_BEFORE_CONFIRMATION` | Live shipment on a `pending`, `validated` or `on_hold` order | Order moves on, or shipment cancelled |
| `DELIVERY_RESULT_CONFLICT` | Section 6.4, or a shipment result the order cannot follow | A person decides |
| `FINAL_RESULT_UNKNOWN` | Linked, but no final result 30 days after shipping | A final result arrives, or a person decides |

`checkShipmentLinks` is one set-based query pair, one to open and one to close, so repeating it changes nothing.

`openOnce` must also remember human decisions. Today's pattern, "insert if none is open" (`order-sync.ts:221`), would reopen a resolved item on every sync. Store an `evidence` key in `metadata` (Shopify status + tracking number + shipment status). Do not reopen an item a person resolved for the same evidence. Automatic closing writes `auto: …`, as `updateStatus` already does.

Notes:

- **Closing the exception never adds the cash back.** Only a shipment does.
- The full sync links first and checks second, so a normal new parcel never raises a false alarm.
- **Orders already `delivered` or `returned_to_sender` with no link** (150 in 2026) should not all become exceptions: they would bury the urgent ones. Show them in the Matching panel under "Finished, courier not confirmed". This narrows rule 3; the Lead or owner should accept or change it.
- **Businesses that ship by hand:** no courier connection, so no exception. Custody is still `unconfirmed` and the cash is not called courier cash. Later, a "Sent by hand" action can create a shipment with `carrier = 'manual'`.

### 6.6 Migration (additive)

- `shopify_order_imports`: add `tracking_checked_at timestamptz`, `tracking_check text` (`linked`, `not_found`, `conflict`), `tracking_check_detail jsonb` (courier state, date, COD; no personal data).
- Partial unique index on `exceptions (organization_id, order_id, reason_code) where status = 'open'`, limited to the five codes above. Older codes may already have duplicates, so leave them out.
- Return inspection table (section 8).
- **No change to `orders.status` values, and no update of the 71 orders.**

**Rollback:** redeploy the previous version. The columns, index and table can stay.

## 7. Behaviour by case

| Case | Order status | Custody and cash | Exception | Sent to Shopify |
| --- | --- | --- | --- | --- |
| Fulfilled, no shipment, with or without tracking | `shipped` | Unconfirmed, 0 courier cash | `SHIPMENT_NOT_LINKED` | Nothing |
| Fulfilled, linked, label only | `shipped` | `label`, 0 | None | Nothing |
| Fulfilled, linked, moving | `shipped` or `out_for_delivery` | With courier, COD counted once | None | Nothing |
| Shipment linked later | Follows the courier | Follows the shipment | Closed automatically | Nothing on a normal store. A store in `SHOPIFY_WRITE_SHOPS` gets "delivered" when the courier says so |
| Same delivery event again | No change | No change | None | Nothing |
| Bosta creation fails or is unclear | No change | None | Error shown; unclear answers wait | Nothing |
| `pending` order with a Bosta shipment (2 live) | Stays `pending`; never confirmed automatically | `conflict`, 0 | `SHIPMENT_BEFORE_CONFIRMATION` | Nothing |
| `delivered` order with only a returned shipment (1 live) | Stays `delivered` | `conflict`, left out of "owes" | `DELIVERY_RESULT_CONFLICT` | Nothing |
| Shopify cancels after dispatch | No change | Follows the shipment | Existing code | Nothing |
| Older than 30 days, no final result | No change | Unconfirmed, or as linked | Marked for review | Nothing |
| Shipped by hand, no courier connection | `shipped` | Unconfirmed, 0 | None | Nothing |

**The two pending orders.** Today the shipment is recorded, the order stays `pending`, and no one is warned. They are not in the "to ship" list, so SATURN will not make a second parcel now. After someone validates and confirms them, they appear there with the tracking number. "Send" then answers OK without moving the order; the next *different* Bosta state moves it. With F5 fixed, the order catches up as soon as it is confirmed.

**The delivered order with a returned shipment.** `pathTo(delivered, returned_to_sender)` is empty, so today nothing happens and the order still counts as cash the courier owes. Two explanations are possible, and the code cannot tell them apart:

1. It was delivered, and this shipment is the customer's return. HYPOTHESIS: SATURN does not read the Bosta delivery type (`RawDelivery` has no such field), so a return pickup looks like a refused parcel.
2. It was never delivered.

A person decides. Case 1: start a return. Case 2: correct the order with a restricted, audited action. Do **not** add `delivered → returned_to_sender` to the state machine: `nextStates` would show that button on every delivered order.

## 8. Returns

### 8.1 What happens today

| Step | Code | Result |
| --- | --- | --- |
| Create | `C/fulfillment/returns/service.ts:148` | Allowed from `shipped`, `out_for_delivery`, `delivered`, `closed`, within 14 days of the **order** date. **Not from `returned_to_sender`** |
| requested → … → received → inspected | `transition` | Status only; no quantities, nothing about condition |
| Inspected → dispositioned, by the screen | `transition` allows it (`:467`) | **No decision, no stock movement** |
| Inspected → dispositioned, by the API | `applyDisposition` (`:598`) | One result for the whole return; no screen calls it |
| Closed | `transition` | The order itself never changes |

`applyDisposition` has no lock and uses several transactions. It skips lines missing from the caller's map and accepts any word. `refurbish` and `outlet` add sellable stock. `discard` raises `damaged` without raising on-hand, so it lowers what can be sold.

**Refused parcels.** Shipping took the units off on-hand. When the parcel comes back, the order becomes `returned_to_sender` and nothing else happens: no receipt, no inspection, no stock.

### 8.2 What the QA branch changes

| Item | `fix/qa-e2e-20261228` |
| --- | --- |
| A line must belong to the order | Fixed |
| The same unit returned twice, also at the same moment | Fixed |
| Order number, readable statuses, button hidden without permission | Fixed |
| The bypass to `dispositioned` | **Still there** (`service.ts:496`) |
| `applyDisposition` | **Unchanged**, compared line by line |
| Split quantities, "needs repair", "rejected", refused parcels | **Missing** |

### 8.3 Smallest correct fix

1. Merge the QA changes, then remove `dispositioned` from what `transition` allows.
2. New table `return_inspections`: return, order line, outcome (`sellable`, `damaged`, `needs_repair`, `rejected`), quantity, location, stock movement, note, person, time. It needs row security with the same permissions as `returns`, plus warehouse staff who may write stock.
3. Replace `applyDisposition` with `inspect(returnId, results[])` in **one transaction**: lock the return; require `inspected`; check that quantities per line add up exactly; find the variant on the server; write results; write movements with `StockService.recordInTransaction`; set the status. A repeat finds the status changed and does nothing.
4. Only `sellable` changes stock: `on_hand +n`, reason `RETURN_RESTOCK`. The other three are recorded and add nothing. Do not use the `damaged` bucket for them; it is subtracted from sellable stock.
5. Let refused parcels start a return: `returns.kind` = `customer` or `refused`. A refused one skips the 14-day window and the final-sale rule, contains every line, starts at `in_transit_back`, and creates no refund. Use a separate check, `canReceiveRefused("returned_to_sender")`, so the customer-return dialog does not change.
6. A person starts it when the parcel arrives. Do **not** create returns for the 109 past refusals: their stock may already have been corrected.
7. Screen: a final dialog with quantities per outcome and a location. Warn when Shopify shows a refund, because the item may already have been restocked there.

A sellable restock by a person at a `SHOPIFY-` location is sent to Shopify once by the existing trigger (`20261212000200_two_way_edits.sql:23-37`).

### 8.4 What the inspection decides

| Outcome | Stock | Return | Order | Money |
| --- | --- | --- | --- | --- |
| Sellable | On-hand +n | Done | Refused: `closed` when every unit is decided. Customer return: stays `delivered` or `closed` | Refund allowed for these units; none for a refused COD parcel |
| Damaged | None | Done | Same | Refund is a separate decision |
| Needs repair | None | Stays open for a second decision | Not closed yet | Same |
| Rejected | None; goods go back to the customer or are held | Done | Same | No refund for these units |

`needs_repair` later becomes `sellable` or `damaged` through the same action. If the release must be smaller, ship steps 1-4 and 7 first. Refused parcels then remain an open P1, and rule 8 is only met for customer returns.

## 9. Tests

New unless marked. DB tests need `RUN_DB_TESTS=1` on a local or CI database, with fake Shopify and Bosta.

| ID | Case | Expected | File in `apps/api/tests/` |
| --- | --- | --- | --- |
| L1 | Fulfilled, no shipment | `shipped`, unconfirmed, courier cash 0, one exception | `shipment-link.integration.test.ts` |
| L2 | Fulfilled and linked | With courier, COD counted once, no exception | same |
| L3 | Fulfilled with tracking, no shipment | As L1; number shown as a claim; no shipment row invented | same |
| L4 | Fulfilled, no tracking (#5690) | As L1; Bosta not called | same |
| L5 | Tracking matches a Bosta delivery | One shipment; order follows; check saved as `linked` | `bosta-shopify-tracking.integration.test.ts` |
| L6 | Bosta reference differs: unknown / names another order | Linked if phone or COD agrees / not linked, conflict exception | same |
| L7 | Shipment linked after import, by sync, webhook and hand | Exception closed as `auto:`; one shipment | same |
| L8 | Same delivery event twice; sync and webhook together | One event, one status change, stock moved once | `bosta.integration.test.ts` (extend) |
| L9 | Returned → inspection | Refused order can be received; no stock moves before the decision | `returns-inspection.integration.test.ts` |
| L10 | Each inspection outcome, and a split | Table 8.4; on-hand rises only by sellable units | same |
| L11 | Creation fails / times out / shipment row cannot be saved | Order not moved; no second parcel | `bosta.integration.test.ts` (extend) |
| L11b | Bosta delivery cancelled, then sent again | A new delivery is made, never "OK" with the old number | same |
| L12 | Uncertain order older than 30 days | Marked for review; status and payment unchanged | `shipment-link.integration.test.ts` |
| L13 | No false courier cash, for each custody value | Only `with_courier` counts; unconfirmed on its own line; also as a finance-role user | `finance.integration.test.ts` (extend) |
| L14 | Status changes between read and write | Newer status kept, no event, no stock change | `shopify-order-race.integration.test.ts` |
| L15 | Pending order with a shipment, also delivered | Exception; after confirmation the order catches up | `bosta.integration.test.ts` (extend) |
| L16 | Delivered order, returned shipment | Status kept, conflict exception, not in "owes" | same |
| L17 | Closed after refusal / after delivery | Not sent as delivered / sent as delivered | `shopify-two-way.test.ts` (extend) |
| L18 | Crash between event and status change | Next run moves the order | `bosta.integration.test.ts` (extend) |
| L19 | Shopify "failed", Bosta still travelling, then delivered | Order ends `delivered` | `shopify-two-way.test.ts` + DB |
| L20 | Old parcel linked, recipes on | No customer message | `recipes.integration.test.ts` (extend) |
| L21 | Sync run three times | One exception, no duplicate shipment, nothing sent to Shopify | `shipment-link.integration.test.ts` |
| L22 | Person resolves; same evidence, then new evidence | Stays closed, then reopens | same |
| L23 | No courier connection | No exception; cash still not courier cash | same |
| R1-R10 | Returns: earlier plan's R1-R10 plus split, repair, rejected, repeat, four at once, failure half way | See `REGRESSION_TEST_PLAN.md` and section 8 | `returns-inspection.integration.test.ts` |

Existing tests to keep green: `shopify-two-way.test.ts:86` (`pending` + `fulfilled` → `shipped`) stays true under Design A.

## 10. Reconciling the 70 orders and #5690 (design, do not run)

**Principles:** read first, change second. Delivery and payment are two separate answers. Nothing is sent to Shopify. No customer is messaged. No stock moves.

### Before starting

1. F3, F4, F5 and F8 fixed, and Design A deployed.
2. A backup, and a saved list of the 71 orders with status, payment and tracking.
3. Confirm `je-x` is not in `SHOPIFY_WRITE_SHOPS`. Otherwise the next sync sends "delivered" to Shopify.
4. One supervised lookup of one number, to confirm Bosta still returns 2025 deliveries.

### Steps

1. **Look up (read-only).** Call `getDelivery` for each of the 70 numbers, at the existing pace. Save the answer in the check columns.
2. **Classify** with the table below. Nothing changes yet.
3. **Report.** Counts and COD per outcome. The total must be 71 orders and 74,715 EGP.
4. **Approve.** The owner approves by outcome, and one by one for doubtful cases.
5. **Apply** through `shipmentFor` + `apply`: verified delivered, returned and in transit only. Small batches, with audit entries.
6. **Check.** Compare with the saved list. Running it again must change nothing.

### Outcome of the delivery question

| Outcome | Evidence | Action | Order |
| --- | --- | --- | --- |
| Verified delivered | Found, state 45, identity agrees | Link; use Bosta's delivery date | `delivered` |
| Returned | State 46 or 60 | Link | `returned_to_sender`. No restock: ask the warehouse |
| Cancelled | State 48 or 49 | Link as cancelled; a person decides, since `shipped` cannot become `cancelled` | No change; stays in review |
| Still in transit | Any moving state | Link. For a 2025 parcel, also open `FINAL_RESULT_UNKNOWN` and ask Bosta | `shipped` or `out_for_delivery` |
| Lost or damaged | State 100 or 101 | Link; open a claim | No change |
| Not found | Bosta says no such delivery | No link; person checks Bosta's own dashboard and exports | No change |
| Ambiguous match | Section 6.2 conflict | No link; show both candidates | No change |
| Manual review | No number (#5690), unknown state, or no date | Search by order name, phone and date in Bosta's dashboard; if found, type the number in the Matching panel | No change |

A repeated error is not "not found". It stays unchecked.

### Outcome of the payment question

| Outcome | Evidence | Action |
| --- | --- | --- |
| COD unknown (starting point for all 71) | No courier statement line | Payment stays `pending`. Never set to collected because the parcel was delivered |
| Reported collected, in full or in part | A line in an imported statement | The existing import sets the amount. It already matches by Shopify's number (`C/finance/settlements/service.ts:586-587`) |
| Nothing due | Verified returned | No cash owed; payment row kept |

**What the owner will see:** when an order is verified delivered, its COD moves to "the courier owes you". For 2025 parcels that may be wrong, because Bosta may have paid long ago. Show delivered orders older than 60 days with no statement line as **"delivered, payment unknown"**, apart from money to chase now. The answer needs Bosta's 2025 payout statements.

**Manual decisions.** An order status changed by a signed-in person is queued for Shopify by the trigger in section 3. A manual correction of these old orders should therefore be written as a system event, with the person named in the audit entry, unless the owner wants Shopify updated too.

## 11. Order of work

| This release | Later |
| --- | --- |
| Custody rule and `cashPosition` (F1) | Stock at non-Shopify warehouses (F9) |
| Exceptions, link check, linking by Shopify's number | "Sent by hand" shipments |
| F3, F4, F5, F6, F7, F8 | Exchanges (F10, F11) |
| Returns 8.3 with refused parcels (F2) | F12-F14, before another courier goes live |
| Labels and Matching panel | Reading Bosta's delivery type |
| Then: the reconciliation, as a separate approved step | Restricted correction action for conflicts |

## 12. Decisions needed and what is not known

**For the owner or Lead**

1. Rule 3 for finished orders without a link: list them (suggested), or open 150 exceptions?
2. Rule 4 for orders Shopify calls delivered with no linked shipment. This design keeps them in "the courier owes you" but should mark them "delivery reported by Shopify only". Applied strictly, the rule would remove them from the figure.
3. Is a parcel with only a label "with the courier"? This design says no, which changes today's figure.
4. Should manual corrections of old orders update Shopify?

**Unknown**

- Whether Bosta returns 2025 deliveries by number, and what `updatedAt` means for them.
- Whether Bosta's Shopify app sends `FAILURE` for a single failed attempt or only for a final one.
- The Bosta delivery type of the one returned shipment.
- Live settings: write-enabled stores, recipes switched on, other warehouses holding stock.

**Not checked:** screens were read, not opened. `packages/db` (legacy), the n8n workflows and the MCP server were only searched for order statuses.
