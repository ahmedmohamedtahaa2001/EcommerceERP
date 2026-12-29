# Finance, COD and settlement review

2026-12-29. Agent 6. Code read: `ERP-cod/saturn` at `32c0ee1704`; the money files are identical in `release/operations-integrity`.
Paths are under `saturn/`. `C/` = `apps/api/src/contexts/`. No live system was read; live figures come from the brief.
Labels: CONFIRMED (read in the code, or run), LIKELY, HYPOTHESIS, UNKNOWN.

## 1. Short answers

1. **Courier cash.** 15 places compute it or something close to it (section 3). Only one, the Delivery page, needs a shipment. The 74,715 EGP comes from `C/finance/finance/service.ts:275`, which looks at the order status only.
2. **One definition.** Cash is "with the courier" only when a linked shipment says so. Everything else stays visible under its own name: "Shipped in Shopify, no linked shipment" and "Delivered, no linked shipment" (section 4).
3. **The COD migration stays valid as it is.** Collection is proved by a statement line, not by a shipment. One gap was found in the import: the same parcel can be counted on two orders (section 5).
4. **Profit.** A tracking number never creates money. Order status does: pending orders already show profit, refused orders regain it when closed, and Shopify refunds are taken off twice (section 6).
5. **Both release blockers can be contained in code.** Neither can be resolved without a real Bosta file, but the app can refuse the unsafe cases (section 8).
6. **The 100% alert** has three causes. Fixing the name alone would raise false alarms (section 7).

## 2. Problems by priority

| # | P | Problem | Evidence | Release |
| --- | --- | --- | --- | --- |
| F1 | P0 | Orders with no shipment count as cash with the courier | CONFIRMED `C/finance/finance/service.ts:273-280` | This one |
| F2 | P0 | Delivered orders with no shipment, or whose only parcel came back, count as "the courier owes you" | CONFIRMED `service.ts:269-272`; also dashboard, digest, two reports | This one |
| F3 | P0 | A file with only a "COD" column is read as cash collected, though its meaning is unknown | CONFIRMED `C/finance/settlements/service.ts:228` | This one: refuse |
| F4 | P0 | A comma file with an unquoted `1,900` can be misread | CONFIRMED `service.ts:169-180` | This one: refuse |
| F5 | P1 | Shopify refunds are subtracted twice from an order's profit | CONFIRMED in code; live extent UNKNOWN. Section 6.3 | This one |
| F6 | P1 | A refused order counts as revenue and profit once it is closed | CONFIRMED `order-profit.ts:81`, run. Section 6.2 | This one |
| F7 | P1 | Pending and shipped orders show profit, and are added to the profit total | CONFIRMED `order-profit.ts:66,103`, run | This one |
| F8 | P1 | Prepaid + delivered is shown as "collected", with no proof of payment | CONFIRMED `service.ts:194-195,236`. New prepaid payments start as `pending`, and no app code moves them | This one |
| F9 | P1 | "Real profit" leaves out courier fees on refused orders and SATURN refunds | CONFIRMED `service.ts:205-215,236-238` | This one |
| F10 | P1 | The collection-rate alert always reads 100% | CONFIRMED `C/customers/crm/service.ts:567` | This one |
| F11 | P1 | One parcel can be counted on two orders if its link changes between two statements | CONFIRMED by reading, not run. Section 5.2 | This one |
| F12 | P1 | `POST /v1/shipments` always calls the Bosta adapter, even for `carrier: "posta"`, then saves the row as "posta" | CONFIRMED `wiring.ts:332`, `C/fulfillment/shipments/service.ts:29-44` | This one: refuse other carriers |
| F13 | P2 | "With courier" and "out for delivery" use the full due, not what is left after a part payment | CONFIRMED `service.ts:273-275` | This one, with F1 |
| F14 | P2 | No way to record a parcel sent with a courier that is not integrated | CONFIRMED. Section 4.4 | Next |
| F15 | P2 | The order profit table covers only the newest 200 orders, but its total looks like the whole period. It also adds currencies together | CONFIRMED `service.ts:347`, `ProfitWidgets.tsx:35-38` | Next |
| F16 | P2 | Product and governorate profit use prices before order discounts, so they are too high | CONFIRMED `service.ts:303,459`; lines and discount are stored apart (`inbound.ts:149-157,308`) | Next |
| F17 | P2 | "Last 7 days" takes off the full month's business costs | CONFIRMED `service.ts:226-234` (on purpose, but not said on screen) | Next: say so |
| F18 | P2 | Refunds still waiting for approval reduce profit | CONFIRMED `order-profit.ts:120-122` | With F5 |
| F19 | P3 | `import.ts` holds an older, unsafe CSV reader (`parseInt`) | CONFIRMED `C/finance/settlements/import.ts:35`. The import route does not use it | Remove if unused |

F6 has probably not reached the live figures yet: the brief's live counts add up to 6,795 with no `closed` order.

## 3. Every place that computes or shows courier cash

"Counts unlinked" = counts an order that has no linked shipment.

| # | Place | Query, in brief | Counts unlinked? | Change |
| --- | --- | --- | --- | --- |
| 1 | Money page, "With courier". `C/finance/finance/service.ts:275-276` | `sum(p.amount_minor) where o.status in ('label_created','shipped')` | **Yes: the 71 orders** | Shared definition |
| 2 | Money page, "Out for delivery". `:273-274` | `o.status = 'out_for_delivery'` | Yes | Shared definition |
| 3 | Money page, "Courier owes you now". `:269-272` | `orderHandedOver and codOpen`, outstanding | Yes | Shared definition |
| 4 | Money page warning, delivered not settled. `:196-197` | Same, a count | Yes | Keep the count; split linked and unlinked |
| 5 | Dashboard "Today". `C/analytics/dashboard/service.ts:126-131` | Same, `o.updated_at < now() - 7 days` | Yes | Shared definition; use the delivery date, because any later edit resets `updated_at` |
| 6 | Morning digest, total. `C/analytics/digest/service.ts:146-148` | Same as 3 | Yes | Shared definition |
| 7 | Morning digest, per currency. `digest/service.ts:171-173` | Same as 3 | Yes | Shared definition |
| 8 | Report "courier-owes". `C/analytics/report-library/catalogue.ts:474-485` | Same as 3; tracking may be empty | Yes | Shared definition; add a "Courier link" column |
| 9 | COD reconciliation page. `C/finance/settlements/service.ts:689-711` | COD + `orderHandedOver`, by delivery date | Yes | Keep the rows; mark them; two unpaid totals |
| 10 | Daily `reconcile()`. `settlements/service.ts:635-641` | COD of orders **placed** that day | Yes | Not courier cash: name it "COD on orders placed" |
| 11 | KPIs `cod_expected_minor`, `cod_collected_minor`. `C/analytics/kpis/service.ts:163-174` | Orders placed that day | Yes | Rename the label; rate: section 7 |
| 12 | Daily report, also MCP `generate_daily_report`. `C/analytics/reports/service.ts:56-64` | Same as 11 | Yes | Rename the label; one currency |
| 13 | Morning report playbook, and the `COD_UNMATCHED` alert. `C/automation/playbooks/service.ts:63-70,86`; `C/customers/crm/service.ts:552-562` | Same as 11 | Yes | Rate as in section 7 |
| 14 | Performance page, "pending COD". `C/platform/observability/module-analytics.ts:151-161` | Outstanding on all open orders, **pending ones too** | Yes | Label "COD on open orders" |
| 15 | Delivery page COD. `C/fulfillment/delivery-analytics/service.ts:88-96` | Needs `s.status = 'delivered'` | **No** | None |

Related, but not courier cash:

- To-ship list and Bosta creation (`C/integration/integrations/bosta/service.ts:188-191,309`): the outstanding amount to ask for. Correct.
- Orders page COD card (`C/sales/orders/pg-store.ts:463`): value of COD orders in the filter, whatever their status.
- WhatsApp recipes (`C/automation/recipes/service.ts:180`): the full due, even after a part payment. P3.

## 4. The shared definition

### 4.1 Rule

> Courier cash is the outstanding COD of an order whose **verified linked shipment** shows that the courier has the parcel or delivered it.

- **Outstanding** = `greatest(amount_minor - greatest(collected_minor, 0), 0)`, as in the COD work.
- **Verified linked shipment** = a `shipments` row of that order and business, with a tracking number **and** a courier id (`carrier_shipment_id`). Later also a shipment recorded by a named person (4.4).
- Shopify's saved tracking number is a claim. It is not a shipment.

Each open COD order goes in one place only:

| Place | Condition | Courier cash? | Label on screen |
| --- | --- | --- | --- |
| `courier_owes` | Customer took the order, and a linked shipment is delivered | Yes, owed now | Courier owes you |
| `out_for_delivery` | Order sent, shipment out for delivery | Yes, to be collected | Out for delivery |
| `with_courier` | Order sent, shipment accepted, in transit, at a hub, or with a delivery problem | Yes, to be collected | With the courier |
| `label_only` | Order sent, label made, not picked up | No | Label made, not picked up |
| `lost` | Shipment lost or damaged | No: a claim | Lost, claim it |
| `shipped_unlinked` | Order sent, no verified shipment | No | **Shipped in Shopify, no linked shipment** |
| `delivered_unlinked` | Order delivered, no verified shipment | No | **Delivered, no linked shipment** |
| `conflict` | Order and shipment disagree, for example a delivered order whose only parcel was returned | No | Needs review |

For an order not marked by Shopify, the label should be "Marked as shipped, no linked shipment".

### 4.2 SQL

It belongs in `C/finance/payments/collection-sql.ts`, beside `codOutstanding`. The shipment part should be the custody rule proposed in `ORDER_FULFILLMENT_LIFECYCLE.md` section 6 (`C/sales/orders/custody-sql.ts`), so there is one rule, not two. That report gives "delivered, no shipment" a softer treatment; see 10, question 1.

```sql
case
  when not <codOpen p> then null
  when <orderHandedOver o> then case
    when s.n = 0 then 'delivered_unlinked' when s.delivered then 'courier_owes' else 'conflict' end
  when o.status in ('label_created','shipped','out_for_delivery') then case
    when s.n = 0 then 'shipped_unlinked'
    when s.delivered then 'conflict'          -- the order has not caught up yet
    when s.out then 'out_for_delivery'
    when s.moving then 'with_courier'         -- also a resend after a return
    when s.label then 'label_only'
    when s.lost then 'lost'
    else 'conflict' end                        -- only returned or cancelled parcels
end as cod_place

cross join lateral (
  select count(*) as n,
    coalesce(bool_or(x.status = 'delivered'), false) as delivered,
    coalesce(bool_or(x.status = 'out_for_delivery'), false) as out,
    coalesce(bool_or(x.status in ('handed_to_carrier','carrier_accepted','in_transit',
                                  'arrived_hub','delivery_exception')), false) as moving,
    coalesce(bool_or(x.status = 'label_created'), false) as label,
    coalesce(bool_or(x.status = 'lost_claim_required'), false) as lost
  from shipments x
  where x.organization_id = o.organization_id and x.order_id = o.id
    and nullif(btrim(x.tracking_number), '') is not null and x.carrier_shipment_id is not null) s
```

**Tested** on a private, empty Postgres 16 with 21 made-up orders: each landed in the expected place, and the places added up to the total outstanding. It was not tested on SATURN's schema, with row security, or for speed.

Rules for using it:

- Finance, analytics, fulfillment and integration import it. Contexts that may not import finance repeat it, and a test compares the results.
- An order with two parcels is counted once, with its whole outstanding amount. SATURN does not store COD per parcel.
- No migration is needed.

### 4.3 What the owner sees

- `GET /v1/finance/cash-position` keeps its fields, with corrected meaning. It adds amount and count for `shippedUnlinked`, `deliveredUnlinked`, `labelOnly`, `lost` and `conflict`.
- Money page: the three cards stay. Below them, a card "Not counted as courier cash" lists each non-zero line and links to the Matching panel.
- The digest shows the line when it is not zero.
- **Expected result for je-x:** "With courier" loses the 71 orders. "Shipped in Shopify, no linked shipment" shows 71 orders and 74,715 EGP. "Courier owes you" will also fall, because many of the 132 delivered orders have no shipment. The Lead should measure it before release (section 10).
- `GET /v1/shipping/unmatched-orders` (`bosta/service.ts:818-834`) already lists sent orders with no tracking. It leaves out delivered ones and stops at 500.
- Old delivered orders may have been paid long ago. Show those older than 60 days with no statement line as "delivered, payment unknown", as the lifecycle report suggests.

### 4.4 Couriers that are not integrated

**Today they cannot record a shipment. CONFIRMED.**

- Linking by hand checks the number at Bosta (`bosta/service.ts:678-703`).
- `POST /v1/shipments`, also used by the MCP tool `create_shipment`, always calls the Bosta adapter, whose addresses are marked as placeholders (`bosta/adapter.ts:22-28`). No web page calls it.
- A person can only move an order to `label_created` when a shipment exists (`C/sales/orders/lifecycle-service.ts:98-104`). Statements can be imported for `posta` and `jt`, but their parcels can only be matched by Shopify's number or the order number.

**Now:** their cash appears under "no linked shipment". It is visible and not called courier cash.
**Next release:** a "Record shipment" action for a signed-in person (`orders:write`, audited): courier name, tracking number, handover date. It saves a normal `shipments` row. An additive migration adds `link_source` (`courier`, `manual`), `recorded_by` and `recorded_at`. The money screens then show "recorded by hand". Never create such a row from Shopify data in the background.

### 4.5 Compared with the code being written in `ERP-ops`

Read on 2026-12-29 at 15:35, uncommitted: `C/sales/orders/custody-sql.ts`, `collection-sql.ts`, `cashPosition`, dashboard, digest and `courier-owes`. The direction is the same. Differences to settle:

| # | Difference | Effect | Suggestion |
| --- | --- | --- | --- |
| D1 | No group for a sent order whose linked shipment has only a label, is lost, was returned, or is already delivered. Also none for a `label_created` order with no shipment | That cash appears on no line: it is hidden | Add one "needs review" total: open COD on sent orders that is in neither `withCourier` nor `custodyUnconfirmed`. Test I2 |
| D2 | `withCourier` and `custodyUnconfirmed` are used without `codOpen` | Orders already paid in full add 0 EGP but are still counted | Add `codOpen` to these amounts and counts |
| D3 | `hasLinkedShipment` needs a tracking number that is not null. A blank one, or a row with no courier id, passes | An unverified row can count as proof | Also require a non-blank number and `carrier_shipment_id` |
| D4 | `handed_to_carrier` is not in the "moving" list | None today: the status exists only as a type (`packages/integrations/src/shipping.ts:15`) | Add it for safety. P3 |
| D5 | `courierOwes` also accepts a delivered order with no shipment when a statement already reported part of its cash | None. **Better than 4.1**: the statement is the courier's own word | Keep it, and use it in place of my rule |
| D6 | Dashboard, digest and `courier-owes` leave out unconfirmed cash and do not show it | Their totals fall with no explanation | Show the second line there too |

## 5. Is migration `20261229000100` still right?

**Yes. Change nothing in it.**

| Assumption | Still valid? | Why |
| --- | --- | --- |
| Collected = sum of statement lines in the payment's currency | Yes | It never reads `shipments` |
| The status follows from due and collected | Yes | Delivery or a shipment cannot set `collected` |
| The due follows the order total | Yes | Not related to shipments |
| One file per business and content | Yes | Not related |

### 5.1 A line matched by Shopify's saved number, on an order with no shipment

This works today: shipment tracking first, then Shopify's number, then the order reference (`settlements/service.ts:582-594`). **Keep it, and count the cash.** The courier itself named that number and reported cash. Requiring a shipment here would hide real money.

- The order becomes `collected` or partial, and the unlinked amount falls by the same sum.
- Do not create a shipment from a statement line, and do not move the order.
- Add to the import result: `withoutShipment` (orders with cash and no linked shipment) and `byReferenceOnly` (matched by order number only, the weakest rule).
- Cash on an order that is refused, cancelled or not sent is saved and counted, but nothing flags it. Add `unexpectedStatus` to the result. P2.

### 5.2 Gap: one parcel, two orders (F11)

The repeat check compares orders, not tracking numbers (`service.ts:412-421,441,778`). Example:

1. Statement 1 has parcel T1 with 500. Shopify's number points to order A. A becomes collected.
2. T1 is then linked to order B, the right one.
3. A revised statement also has T1 with 500. It now matches B, which has no earlier cash. No question is asked, and 500 is counted on both.

**Fix, in the import:** also read earlier lines with the same tracking number on **another** order. If either line has money, ask for a decision (`settlement-repeats`, new reason `movedParcel`). For this reason "count" should be refused until the first line is corrected.
**Fix, when linking a shipment:** if that number already has statement lines on another order, open an exception. Do not move the money by itself. A later "move line" action must call `recomputeCollections` for both orders in one transaction.

Lines that matched no order stay unmatched after a later link: no re-match exists. P2, next release, with the repeat check run first.

## 6. Does a status ever imply money?

| Signal | Collected? | Revenue or profit? |
| --- | --- | --- |
| Tracking number | No | No. It is used only to match |
| `fulfilled`, so `shipped` | No, but it counted as courier cash (F1) | **Yes**: per-order profit (F7) and product sales (`C/catalog/catalog/sales.ts:17`) |
| `delivered`, COD | No | Yes, in the delivered and gross profit figures. Acceptable if labelled "delivered, not all collected" |
| `delivered`, prepaid | **Yes, without proof** (F8) | Yes |
| `closed` after a refusal | No | **Yes** (F6) |
| `pending` | No | **Yes** (F7) |

`computeProfit` was run with a 1,000 EGP order, cost 400, shipping 60 and COD fee 1%:

| Status | Profit today | Should be |
| --- | --- | --- |
| Pending | +600 | Expected only; not in a profit total |
| Shipped | +530 | Expected only |
| Delivered | +530 | +530 |
| Refused | −60 | −60 |
| Refused, then closed | **+530** | −60 |
| Delivered, 200 refunded in Shopify (total now 800) | **+132** | +332 |
| Delivered, fully refunded (total now 0) | **−1,460** | −460, or −60 if the goods are sellable again |

### 6.2 Smallest fix for closed refusals (F6)

- `order-profit.ts`: select `not (<orderHandedOver o>) and o.status in ('returned_to_sender','closed') as refused`. `computeProfit` uses `refused` in place of `status === "returned_to_sender"` at lines 76, 81 and 183.
- `finance/service.ts`: replace `o.status in ('delivered','closed')` with `orderHandedOver("o")` at lines 192-195, 212, 222 and 316. In `byGovernorate` (450-476) compute `handed_over` and `refused` inside the first query. This also fixes the refusal rate, which improves today when a refused order is closed.
- `report-library/catalogue.ts`: the same for the constant at line 36 and the refusal counts at 96-100.
- P2, next: `customer-insights/service.ts:76`, `leads/service.ts:210`, `confirmations/service.ts:352`, `catalog/sales.ts:17`.

### 6.3 Double refund (F5)

`orders.total_minor` is Shopify's **current** total, already after refunds (`inbound.ts:118-121`, `order-backfill.ts:555-566`). `order-profit.ts:123,160` then subtracts `refunded_minor` again.

**Fix:** for an order imported from Shopify, show the Shopify refund but do not subtract it. Subtract only approved SATURN refunds above it: `greatest(saturn_approved - shopify_refunded, 0)`.
**UNKNOWN:** whether Shopify lowers the current total for a refund of an amount with no items. Check Shopify's documentation or a test order first. If it does not, subtract only that part.

### 6.4 Pending and prepaid (F7, F8), and "Real profit" (F9)

- Add `stage` to each order profit: `expected` (not delivered), `delivered` or `refused`. Totals add only `delivered` and `refused`. The order card says "Expected profit" for the rest.
- Prepaid counts as collected only when `shopify_order_imports.financial_status` is `paid` or `partially_refunded`. Show the rest as "prepaid, payment not confirmed".
- "Real profit": include fees on refused orders, subtract SATURN refunds, and use `orderHandedOver`.
- It compares cash collected with the cost of **all** delivered goods. With no statement imported it is negative by design. Put the "N delivered orders not reported collected" warning beside the main figure.

## 7. The collection-rate alert (F10)

Re-checked, still true. Causes: (1) `crm/service.ts:567` reads `cod_collection_rate`, but the figure is `cod_collection_rate_percent`, so it falls back to 100; (2) the figure covers only orders placed today; (3) nothing in the app calls `POST /v1/alerts/evaluate`.

**Fix, all together:**

1. `kpis/service.ts:175-179`: redefine `cod_collection_rate_percent` as **the share of COD due that statements report collected, on orders delivered 7 to 30 days before the chosen day**:
   - included: COD, `orderHandedOver`, verified delivered shipment, due above 0, business currency;
   - date: the last `delivered` event;
   - value: `floor(1000 * sum(covered) / sum(due)) / 10`, so 99.96% never reads as 100.
2. With nothing due, or no statement ever imported, **leave the figure out**. The Reports page shows "No data".
3. `crm/service.ts:566-574`: read the right name, with no fallback. No figure means no alert:

```ts
const rate = byMetric.get("cod_collection_rate_percent");
if (thresholds.codCollectionRate !== undefined && rate !== undefined) { /* existing check */ }
```

4. `kpis/routes.ts:115-117`: refuse a limit that is not a number from 1 to 100. Today "abc" is accepted and fires.
5. `COD_UNMATCHED` (`crm/service.ts:552-562`): compare with `courier_owes` older than 7 days, not with today's orders.
6. Add the rate to the morning digest, which already runs on a timer.
7. Use the same function in the morning report playbook (`playbooks/service.ts:86`), and update `docs/kpis.md:25` and the tests that expect 100 (`cod-partial-collection-consumers:193`).

The 7 days are a placeholder until the owner says how long Bosta takes to pay.

## 8. The two release blockers

### 8.1 What Bosta's "COD" column means: contained, not resolved

**Evidence:** in Bosta's own API, as SATURN uses it, `cod` is the cash **to collect** (`bosta/client.ts:40,222`). LIKELY the export's "COD" has the same meaning, which would make every unpaid parcel read as collected. No real statement has been seen.

**Containment:**

- `readStatement` also returns `cashColumn`: `collected`, `cod` or `simple`. An explicit collected column already wins (`service.ts:227-228`).
- `importWithDetails` refuses `cod` with 409 `settlement-cod-meaning` and saves nothing, unless the setting `settlements.cod_column.<carrier>` = `collected` exists. It needs `finance:write` and an audit entry naming the file it was checked against.
- The setting is off by default, for every carrier. `التحصيل` and `قيمة التحصيل` are treated the same way.
- Do not guess from the shipment status: a delivered parcel can still have been short-paid.

This removes the danger. The cost is that a COD-only file cannot be imported until the owner confirms its meaning. No statement has been imported yet, so nobody loses a working feature.

### 8.2 Ambiguous comma rows: contained, with a small remainder

`T1,1,900,300` can be fee 1, cash 900, or fee 1,900, cash 300. It cannot be told apart by counting cells. **Rule, for comma files only:**

1. A row is ambiguous when two neighbouring unquoted cells could be one number (1 to 3 digits not starting with 0, then exactly 3 digits, with optional decimals), and at least one is a money column.
2. Accept the file if it shows how it writes thousands: a money cell with a plain number of 4 digits or more (`1900`), or a quoted one (`"1,900"`).
3. Otherwise refuse the whole file with `settlement-ambiguous`, naming the rows.
4. Way out: the person types the statement's total cash. The import continues only if it equals the sum SATURN read. Or they export with semicolons or tabs.

A small script ran this rule on 12 samples. It refused the blocker row, a file where every row is split, and `tracking,amount,note` with `15,000`. It accepted quoted cells, decimals, and `500,50`.

- **Cost:** `65,300` in a file with no large amount is refused, although it may be right.
- **Remainder:** a file edited by hand that mixes both styles still passes rule 2. To close it fully, always ask for the total on comma files. Recommended if the owner accepts one more field.

Keep every existing refusal. Splitting must remember which cells were quoted; `splitCsv` loses that today.

**With 8.1 and 8.2 in place, the COD work can be released.** Without them, keep the rule "do not import a real statement in production".

Also P2: an `Amount` column is read as piastres (`service.ts:210`). Whole pounds would read 100 times too small. Require the header `amount_minor`, or accept `amount` only with SATURN's other column names.

## 9. Every money figure shown to a user

| Screen | Name | Definition today | Correct? | Change |
| --- | --- | --- | --- | --- |
| Money | Placed | Totals of non-cancelled orders placed in the period | Yes | – |
| Money | Delivered | `delivered` + every `closed` | No, F6 | `orderHandedOver` |
| Money | Collected | Statement cash + all delivered prepaid | No, F8 | Prepaid needs proof; say "reported collected" |
| Money | Courier fees | Statement fees on delivered orders | No, F9 | Add refused orders |
| Money | Due to you | Collected − fees | Misleading: includes prepaid money the courier never held | Rename "Cash after courier fees"; SATURN records no transfers |
| Money | Product cost | Recorded cost of delivered goods | No, F6 | `orderHandedOver` |
| Money | Business costs | Whole months touched by the period | Misleading, F17 | Say so |
| Money | Real profit | Due − product cost − business costs | No, F9 | 6.4 |
| Money | Courier owes you now | Delivered, outstanding | No, F2 | Section 4 |
| Money | Out for delivery | Order status, full due | No, F1, F13 | Section 4 |
| Money | With courier | Order status, full due | No, F1, F13 | Section 4 |
| Money | Profit by product | Units × price − cost, all `closed` | No, F6, F16 | Handed over; later spread discounts |
| Money | Profit, refusals by governorate | Same, minus fees | No, F6, F16 | Same |
| Money, order page | Profit per order | Every non-cancelled order | No, F5-F7, F18 | 6.2-6.4 |
| Money | Profit total and margin | Sum of the newest 200 | No, F15 | Total on the server, per currency |
| COD page | Expected | Due of delivered COD | Yes, but includes unlinked | Split |
| COD page | Reported collected, partial, over | `collected_minor` | **Yes** | – |
| COD page | Fees | Statement fees in the payment's currency | Yes, for these orders | – |
| COD page | Expected from courier | Collected − fees | Yes. It does not say the money arrived | – |
| COD page | Not collected yet | Outstanding, nothing reported | Yes, but includes unlinked | Split |
| COD page | Unmatched lines | Latest 200 lines | Yes | Say when there are more |
| Order page | Collected | `collected_minor` | **Yes** | – |
| Order page | Outstanding | Due − collected, any status | Misleading on cancelled and refused orders | Hide there |
| Orders list | COD card | Value of COD orders in the filter | Yes, as "COD orders" | – |
| Dashboard | COD not collected | Delivered, unchanged for 7 days | No, F2 | Section 4 |
| Dashboard | Late orders value | Totals, currencies added | Partly | Business currency only |
| Digest | Cash collected yesterday | Lines imported yesterday | Yes. Import day, not collection day | Say "reported" |
| Digest | The courier owes you | As on the Money page | No, F2 | Section 4 |
| Reports | COD expected, collected | Orders placed that day, currencies added | Misleading | Rename; one currency |
| Reports | COD collection rate | Same, 100% when empty | No, F10 | Section 7 |
| Reports | Unmatched COD value | Unmatched lines that day, currencies added | Partly | Business currency |
| Report library | Courier-owes | Delivered, outstanding | No, F2 | Section 4 |
| Report library | Best customers, ad return, profit by product | All `closed`; ad return adds currencies | No, F6 | Handed over; one currency |
| Report library | Daily orders value | Includes cancelled orders | Misleading | Leave them out |
| Delivery | COD expected, collected, gap, rate | Delivered shipments created in the period | **Yes**, currencies added | Business currency |
| Performance | Pending COD | All open orders | Misleading | Rename |
| Customers | Total spent | Every non-cancelled order, pending and refused too | No, P2 | Handed over only |
| Customer profile (API) | `totalSpentMinor` | **All** payments, cancelled too (`crm/service.ts:78-84`) | No, P2 | Same |
| Products | Sales | Every order not cancelled or refused, pending too | Misleading | Say "ordered" |
| To ship | COD | Outstanding | **Yes** | – |
| Scorecard | Cost per shipment | Statement fees ÷ shipments | Yes. Reads 0 when no statement exists | Show "No data" |

**Agents and API.** MCP has no tool for courier cash. `generate_daily_report` carries the misleading COD figures under `reports:read`; `get_order` carries the correct payment fields. Finance routes need `finance:read`. Every new field must be added to `openapi.ts`.

## 10. Before release: checks and decisions

**Read-only live checks for the Lead:**

1. Order count and outstanding COD per `cod_place` (section 4.2), with and without `delivered_unlinked`.
2. Imported orders with `refunded_minor > 0`: how many, and does `total_minor` already equal the original total minus the refund?
3. Delivered `prepaid` orders by `financial_status`.
4. `closed` orders with a `returned_to_sender` event. Expected: 0.
5. `shipments` rows with no `carrier_shipment_id` or no tracking number. Expected: 0. Any found would move to "no linked shipment".

**Owner decisions, with a safe default:**

| # | Question | Default |
| --- | --- | --- |
| 1 | Delivered in Shopify, no linked shipment: owed by the courier? | No. Show it on its own line |
| 2 | How many days does Bosta take to pay? | 7 |
| 3 | What does Bosta's COD column mean? | Refuse until a real file is seen |
| 4 | Always ask for the statement's total? | Only when a row is ambiguous |

**This release:** F1-F13 and F18. **Order:** F3 and F4 first, then F1, F2 and F13, then profit, then the alert. If time is short, F1-F4 and F11 are the minimum, and the profit figures should be labelled as not final.
**Later:** shipments recorded by hand, re-matching and correcting lines, F15-F17, customer spend, and a record of the courier's bank transfers.

## 11. Invariants to test

Suggested files: `apps/api/tests/cod-place.integration.test.ts` (new), `cod-partial-collection*.test.ts`, `profit-and-costs.test.ts`, `finance.integration.test.ts`, `collection-rate.integration.test.ts` (new).

| # | Must always hold |
| --- | --- |
| I1 | With no verified shipment, courier cash is 0, for every order status |
| I2 | Each open COD order is in at most one place, and the places add up to the total outstanding |
| I3 | An excluded amount is always returned with its count |
| I4 | Money page, digest, dashboard (without its age limit) and report agree for the same data |
| I5 | Linking a shipment moves the amount once. Two parcels, or a resend, never count an order twice |
| I6 | 300 of 500 collected: 200 remains, in every place |
| I7 | `shipped`, `delivered`, `closed` and a tracking number never change `collected_minor` or the payment status |
| I8 | A line matched by Shopify's number on an unlinked order counts as collected and creates no shipment |
| I9 | One tracking number never adds cash to two orders without a person's decision |
| I10 | Closing an order never changes its profit or the refusal rate |
| I11 | A pending or shipped order adds 0 to any profit total |
| I12 | A refund is subtracted once: 1,000 with 200 refunded gives 800 kept |
| I13 | Prepaid without proof of payment is never "collected" |
| I14 | A COD-only file is refused by default and saves nothing; with an explicit collected column it is accepted |
| I15 | Every ambiguous sample in 8.2 is refused; a wrong typed total is refused |
| I16 | Collection rate: healthy business no alert; 300 of 500 = 60%; nothing due = no figure; limits "abc", 0 and 101 refused; every figure an alert reads exists in the KPI list |
| I17 | Amounts in two currencies are never added |
| I18 | A second business, and a finance-only user under row security, see only their own correct figures |

**Existing tests to adjust, without weakening them:** fixtures that insert `shipments` with no `carrier_shipment_id` (for example `cod-partial-collection.integration.test.ts:58`, `cod-partial-collection-consumers:67`), and imports that use a `COD` header (`cod-partial-collection.integration.test.ts:451,538,551,610`, `cod-settlement-reconcile:79`), which need the setting turned on.

## 12. Not checked

- Live data, a real Bosta statement, and Bosta's or Shopify's documentation.
- The screens in a browser. Labels were read in the code.
- The proposed SQL on SATURN's own schema: row security and speed.
- F11 was read, not reproduced.
- Manufacturing costs, purchase orders, quotations and landed cost.
