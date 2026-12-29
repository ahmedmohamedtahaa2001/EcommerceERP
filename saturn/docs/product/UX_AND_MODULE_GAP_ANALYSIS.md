# SATURN: screens and module gaps, and the design for this release

Date: 2026-12-29. Author: Agent 8 (frontend and product experience).
Read in: worktree `ERP-cod` (branch `fix/p0-cod-partial-collection`, `32c0ee1704`), compared with `ERP-qa` where noted.

**How this was checked.** By reading code and the earlier Madar study (three documents, four screenshots). Nothing was run: no tests, server, browser, database or live access. Phone layout, screen reader use and contrast were **not** tested. The deeper Madar notes planned for `docs/reverse-engineering/madar` did not exist when this was written.

**Labels.** CONFIRMED = read in the code. LIKELY = follows from the code, not run. HYPOTHESIS = needs a check. UNKNOWN = could not be learned. **PROPOSAL** = a field, route or category that does not exist today.

**Paths.** `web/` = `saturn/apps/web/src/`, `api/` = `saturn/apps/api/src/contexts/`, `domain/` = `saturn/packages/domain/src/`, `contracts/` = `saturn/packages/contracts/src/`.

---

## 1. Short answer

1. **The review queue already half exists.** `/shipping` has a "Bosta matching" tab. Upgrade it. Do not add a page, and do not use Exceptions or the orders board (section 4.1).
2. **Several screens say "all is well" when they failed to load**, or when the work was never done. Fix these first. A new warning is worth little next to a false all-clear.
3. **"Shipped in Shopify, no linked shipment" is a computed fact, not a new order status.** The order stays "Shipped" and gains a second, worded tag. It disappears by itself once a shipment is linked or an outcome is recorded.
4. **Money must split "with the courier"** into confirmed (a linked shipment) and not confirmed. Today the whole live figure (74,715 EGP, 71 orders, from the brief) is unconfirmed.
5. **Returns can finish with no decision**, and the existing decision endpoint puts unsellable goods into sellable stock.

---

## 2. Ranked findings

### P0: the screen or figure says something untrue

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| F1 | CONFIRMED. A return can go inspected → "Outcome decided" → closed with no decision and no stock movement. The page only offers "Move to {next}". | `api/fulfillment/returns/service.ts:461-470`; `web/pages/returns/ReturnsPage.tsx`; no disposition call in `web/lib/api/returns.ts` | Section 7. Refuse `inspected → dispositioned` in `transition`; only saving decisions may do it |
| F2 | CONFIRMED. `refurbish`, `outlet` and `liquidate` all add to `on_hand`, the sellable bucket. This breaks the owner's rule. | `api/fulfillment/returns/service.ts:616-621` | Only "Sellable" adds to `on_hand` |
| F3 | CONFIRMED by reading. `discard` adds to `damaged` only. Availability is on hand **minus** reserved, quarantined and damaged. So throwing away 1 returned item also makes 1 good item unavailable. | `api/fulfillment/returns/service.ts:619-620`; `api/inventory/stock/pg-store.ts:138-148` | For this release, keep unsellable quantities on the return record and write **no** stock movement for them |
| F4 | CONFIRMED. "With the courier" adds every `label_created` or `shipped` order with no check for a shipment. | `api/finance/finance/service.ts:275-276` | Section 3.4 |
| F5 | CONFIRMED. Bosta matching shows "Everything matches" while loading **and** when the orders request fails. | `web/pages/shipping/MatchingPanel.tsx:46-47`, `:86-87` | Section 4 |
| F6 | CONFIRMED. A repeated Bosta page is saved as "all history read"; Health then shows "All read". | `api/integration/integrations/bosta/service.ts:883-888`; `web/pages/integrations/health/center-i18n.ts` (`hc.history.complete`) | Section 6 |
| F7 | CONFIRMED. The dashboard "needs attention" list has no error branch. If both requests fail it says nothing is waiting. | `web/pages/dashboard/AttentionList.tsx:83`, `:182` | Show `ErrorState`; if one of two fails, show its rows plus "Part of this list couldn't load" |

A short toast does announce failed first loads (`web/components/LoadErrorNotifier.tsx`), so F5 and F7 are not fully silent. The false text stays after the toast has gone.

### P1: work is blocked or easy to get wrong

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| F8 | CONFIRMED. Warehouse roles cannot receive or inspect a return: it needs `orders:write`, they hold `inventory:write`. The decision needs `inventory:write`. Only owner and manager can do both. | `api/fulfillment/returns/routes.ts:29,112,138`; `domain/rbac.ts` | Section 7.4 |
| F9 | CONFIRMED. Refused parcels (`returned_to_sender`) cannot enter returns: not a returnable state, and there is a 14-day window from order creation. | `domain/order-state-machine.ts:29`; `api/fulfillment/returns/service.ts:157` | "To receive" list, section 7 |
| F10 | CONFIRMED. The order page says "No delivery for this order yet" when the shipments request failed, and when SATURN already holds Shopify's tracking number. | `web/pages/orders/OrderShippingCard.tsx:134` | Section 3.2 |
| F11 | CONFIRMED. Linking has no preview. `trackOrder` links and moves the order at once, without comparing reference, phone or COD. | `api/integration/integrations/bosta/service.ts:678` | "Check" first, then "Link" |
| F12 | CONFIRMED. The matching tab is held in `useState`, so nothing can link to it. | `web/pages/shipping/ToShipPage.tsx:29` | `?tab=matching` |
| F13 | CONFIRMED. The Bosta card always shows a green toast, even when another sync was running ("0 deliveries") or history is incomplete. The web type omits `historyComplete` and `busy`. | `web/pages/integrations/BostaCard.tsx:103`; `web/lib/api/bosta.ts:12` | Section 6 |
| F14 | CONFIRMED. Delivery and the orders board show a loading skeleton for ever after an error. | `web/pages/delivery/DeliveryPage.tsx:54`; `web/pages/fulfillment/OrdersBoardPage.tsx:26` | `ErrorState` with retry |
| F15 | CONFIRMED. The courier filter counts an order as "Bosta" if Shopify named Bosta, even with no linked shipment. | `api/sales/orders/pg-store.ts:311-322` | Keep it; add the link filter (3.1) |
| F16 | CONFIRMED. "Failed deliveries this week" uses `updated_at` and links to `/returns`, which does not list refused orders. | `api/analytics/dashboard/service.ts:119` | Link to the new "To receive" tab |

### P2: consistency

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| F17 | CONFIRMED. Raw codes and IDs on screen: returns show the first 8 characters of an order ID and raw reasons (fixed in `ERP-qa`, not released); exceptions show the owner's raw user ID and ask for one. | `web/pages/returns/ReturnsPage.tsx`; `web/pages/exceptions/ExceptionsPage.tsx:85`; `AssignDialog.tsx` | Bring in the QA fix; use a people picker |
| F18 | CONFIRMED. No label for `DELIVERY_EXCEPTION`, `DELIVERY_ESCALATION`, `SHOPIFY_CANCELLED_AFTER_DISPATCH`, `EXCHANGE_OUT_OF_STOCK`. | codes in `api/fulfillment/delivery-analytics/exception-routing.ts:20-26` and `api/integration/integrations/shopify/order-sync.ts:93`; no match in `web/` | Add labels in both languages |
| F19 | CONFIRMED. Bulk order actions count failures but never say which order or why. | `web/pages/orders/OrdersBulkBar.tsx:42` | Per-row result list (4.5) |
| F20 | CONFIRMED. Returns show 50 and stop, though the API returns a next page. | `web/pages/returns/ReturnsPage.tsx` | "Show more" |
| F21 | CONFIRMED. Arabic mixes formal and Egyptian wording, and "Bosta" with "بوسطة". | health and COD texts vs shipping and dashboard | New texts here use plain Egyptian and "بوسطة"; align the rest later |
| F22 | CONFIRMED. Near-duplicate menu items: Exceptions and Alerts (same icon), Integrations and Connections (same icon). | `web/layout/nav-model.ts` | Different icons now; merge later |
| F23 | CONFIRMED. These pages load data with neither `isError` nor `ErrorState` in the page file: Performance, Analytics, New customer, Bulk, Morning report, Orders board, Connections, Adjustments, Transfers, Reservations, Delivery, Costs, New order. A child component may still handle it; only Delivery and the board were read closely. | text search of `web/pages/**/*Page.tsx` | One sweep with a shared pattern |

### P3: later

Figure definitions on every tile, a "How this page works" button, saved views, CSV export of the current filter, and one table pattern (`DataTable` is used once; many pages use raw `<table>` and `<select>`).

---

## 3. "Shipped in Shopify, no linked shipment" on each screen

**One rule, one place (PROPOSAL).** An order is *unlinked* when its status is `label_created`, `shipped` or `out_for_delivery` **and** it has no `shipments` row with a tracking number. This matches the rule already in `GET /v1/shipping/unmatched-orders` (`api/integration/integrations/bosta/service.ts:818-834`). Write it once as a shared SQL fragment and use it for the list, counts, money and queue, so the numbers always agree.

- It is not an order status. No change to `domain/order-state-machine.ts`.
- The 150 delivered or returned orders with no Bosta link are **not** in this count. Their outcome is known. Offer them later as a separate filter.
- Colour never carries the meaning alone. The words are always there.

### 3.1 Orders list

| Item | Design |
| --- | --- |
| Tag | `Tag tone="warning"` under `StatusPill` in `web/pages/orders/OrdersTable.tsx`, on both table and phone card |
| Data | PROPOSAL: `shipmentLink: "linked" \| "unlinked" \| null` on `OrderListItem` (`web/lib/api/orders.ts:199`) |
| Filter | New key `link` in `MORE_FILTER_KEYS` (`web/pages/orders/OrdersMoreFilters.tsx:9`); removable chip through `ActiveFilters`; same condition in the list **and** the summary query |
| Deep link | `/orders?range=all&link=unlinked`. `range=all` is required: the default is 3 days (`web/lib/orders/ranges.ts:10`) and would hide every one of these orders |

### 3.2 Order page

In `web/pages/orders/OrderShippingCard.tsx`:

1. Request failed → `ErrorState` with retry. Never "No delivery".
2. Unlinked → `Card variant="alert"` first in the card: title, one sentence, Shopify's tracking number (`dir="ltr"`, monospace) and three buttons: **Check this number** (primary), **Use another number**, **Record what happened**.
3. No number saved → the sentence says so and the first button is hidden.
4. Neither → today's "No delivery" text.

In `OrderDetailPage.tsx`, show the same tag beside the status. For unlinked orders, hide the one-click "Out for delivery" and "Returned to sender" buttons, which today need no reason or confirmation. "Record what happened" replaces them. Hide the Bosta actions when Bosta is not connected.

### 3.3 Dashboard

One warning row in `AttentionList.tsx`, placed after late orders: count, COD amount, link to `/shipping?tab=matching`. Hidden at zero. PROPOSAL: `unlinkedShipped: { count, codMinor }` on `/v1/dashboard/today`. Show the same row to roles whose home is `WorkHome` and who can open Shipping. Show the amount only with `finance:read`.

### 3.4 Money page

| Tile (`web/pages/finance/MoneyPage.tsx`) | Meaning after the change |
| --- | --- |
| Courier owes you now | renamed "Delivered, not yet reported collected" |
| Out for delivery | orders **with** a linked shipment |
| With the courier | `label_created` or `shipped`, **with** a linked shipment |
| **Marked shipped, not confirmed** (new, amber accent) | every unlinked order in the three states; links to the queue |

- PROPOSAL: `unconfirmedMinor`, `unconfirmedOrders` on the cash position. The new tile must not be added to "owes you" or to any total called cash.
- Hide the tile at zero. The rail already stretches to match the card beside it, so four tiles still end on one line. Check at 1280 and 1440 px.
- A failed request must show `ErrorState`, not "—".
- Expected on live after release, from the brief: "With the courier" becomes about 0 and the new tile about 74,715 EGP for 71 orders. The two pending orders with a Bosta label are in neither. **Tell the owner first**: the figure moves, no money is lost.

### 3.5 Delivery screens

`web/pages/delivery/DeliveryPage.tsx` counts only rows in `shipments`, dated by when SATURN linked them. Add one line under the header: "{n} shipped orders have no linked shipment, so they are not in these figures", with a link. Add `ErrorState` and `StaleDataNotice`. Rename nothing else in this release.

---

## 4. The review queue

### 4.1 Where it lives

| Option | Verdict | Why |
| --- | --- | --- |
| Exceptions | No | It would store 71 rows, all overdue after the flat 24 hours. "Resolve" is free text and changes nothing on the order, so a row could close with the problem still there |
| Orders board | No | Read-only cards; no columns, filters or actions |
| **`/shipping?tab=matching`** | **Yes** | Same rule, same permission, already in the menu. Rows are computed, so they leave when the fact changes |

Tab label: "Not linked ({n})". `Tabs` accepts text labels, so the count goes in the text.

### 4.2 Layout

Replace the two narrow cards with one full-width view and a `Segmented` switch:

- **Orders without a shipment** (default).
- **Bosta deliveries without an order** (today's right card). It must say "Showing the newest {n} Bosta deliveries". Today it reads page 1 only and does not say so.

Above the table, show a warning line when Bosta history is partial: a missing match may only mean SATURN has not read that far.

### 4.3 Columns

| Column | Content | Note |
| --- | --- | --- |
| Select | checkbox | only with `orders:write` |
| Order | SATURN number, Shopify name below | link to order |
| Customer | name, phone | phone `dir="ltr"` |
| Placed | Shopify's placed date | replaces "Since", which uses `orders.updated_at` (the import time) |
| COD | amount with currency | end aligned |
| Tracking in Shopify | saved number, or "No number" | already stored in `shopify_order_imports.tracking_number`; today the person must type it |
| Check result | tag and words, below | "Not checked yet" by default |
| Actions | Check, or Link; More: another number, record what happened | |

Under `lg`, use the phone card layout from `OrdersTable`.

**Check results**

| Result | Tone | Link allowed |
| --- | --- | --- |
| Not checked yet | neutral | no |
| Matches | success | yes, single or bulk |
| Found, details differ | warning | one at a time, after a confirmation listing the differences |
| Bosta doesn't know this number | alert | no |
| Linked to another order | alert | no; show that order |
| Couldn't check | warning | no; retry |

"Matches" needs the Bosta reference to name this order, **or** both phone and COD to agree. Bosta's delivery object already carries reference, receiver phone, COD and created date (`api/integration/integrations/bosta/client.ts:28-48`). A missing value counts as "not compared", never as agreement.

### 4.4 Filters

Search (order, phone, tracking number); number: all, has number, no number; check result; placed from and to. Sort by placed date, oldest first. Keep all of it in the URL. 50 rows a page from the server with a real total; today the API returns up to 500 with no total.

### 4.5 Actions

| Action | What happens | Limit |
| --- | --- | --- |
| **Check with Bosta** | Reads only. Changes nothing | up to 50 selected |
| **Link** | Checks again on the server, links, then the order follows Bosta's status through the existing lifecycle | up to 50, "Matches" rows only |
| **Use another number** | Small form → check → link | one |
| **Record what happened** | See below | one |

Bulk results are a list, one line per order, that stays open: linked / skipped / failed and the reason. A toast alone is not enough. Run Bosta requests one after another. Its rate limit is UNKNOWN; stop and keep partial results if Bosta refuses.

PROPOSAL routes: `POST /v1/shipping/unmatched-orders/check`, `POST /v1/shipping/unmatched-orders/link`, `POST /v1/orders/:id/shipping-outcome`. Each goes in `contracts/openapi.ts`; the two that write call `recordAudit`.

**Record what happened** (`Modal`)

| Field | Rule |
| --- | --- |
| What happened | Delivered / Came back to us / Don't know yet |
| Date | required for the first two; not in the future, not before the order |
| How do you know? | required: Courier's website / Courier told us / Customer told us / The parcel is with us / Other |
| Note | required, 10 characters or more |

- **Delivered** walks shipped → out for delivery → delivered, marking the middle step implied, as the Bosta path does (`service.ts:595-635`). It does **not** mark money collected. The dialog says so.
- **Came back to us** moves to `returned_to_sender`. It adds **no** stock. The order appears in Returns → To receive.
- **Don't know yet** saves the note and leaves the row in the queue.
- "Lost" has no order status today. Leave it for later instead of hiding it inside "returned".
- **Store warning.** `ShopifyOrderSync.push` sends delivered states to Shopify when the store accepts writes (`api/integration/integrations/shopify/order-sync.ts:233-275`). It runs in the ordinary sync too, not only for a person's edit. So recording **or linking** a delivered order may mark it delivered in Shopify. Whether that notifies customers is UNKNOWN. The Lead must settle this before anyone links the 71 orders.

### 4.6 Permissions

View: `orders:read`. Check, link and record: `orders:write`, as `bosta-tracking` today. Without it, hide the checkboxes and buttons. RBAC question for the Lead: should "Record what happened" be limited to manager and owner, since it changes profit figures? Recommended: yes for this release.

### 4.7 States

| State | Show |
| --- | --- |
| Loading | `Skeleton` rows, never the empty text |
| Failed | `ErrorState` with retry |
| Refresh failed, old data present | `StaleDataNotice` above the table |
| Empty, no filters | "Every shipped order has a linked shipment", only after a successful response |
| Empty, with filters | "No orders match these filters" and a clear button |
| Bosta not connected | Table still works; check and link disabled with the reason; recording still works |
| Bosta history partial | Warning line from 4.2 |

**Accessibility.** Each checkbox and input names its order. Results go to an `aria-live="polite"` region. Focus returns to the row after a dialog, or to the next row if it left. Tables keep a visible header and an `ariaLabel`.

---

## 5. Other screens: smallest useful changes

| Screen | This release | Later |
| --- | --- | --- |
| Exceptions | Four missing labels; owner names | Search, filter, reason counters, link to the fix |
| Orders board | Error state | Actions |
| Bulk bar | Reason per failed order; `ConfirmDialog` instead of `window.confirm` | Server-side bulk route |
| Sync panel | Section 6 | |
| Menu | Different icons for the look-alike pairs | Merge Integrations with Connections; bring Alerts and Exceptions together |

---

## 6. An honest Bosta sync state

### 6.1 States

| State | When | Tone |
| --- | --- | --- |
| Complete | the **last** page read was short or empty | success |
| Partial | a page repeated, time ran out, or an older page failed | warning |
| Failed | the newest pages could not be read | alert |
| Running | a pass holds the lock | info |
| Never | no pass yet | neutral |

A repeated page is **partial**, not complete. Today two of these are hidden: the repeat sets `historyComplete = true` (`service.ts:887`), and an older page's error is swallowed (`if (history) break`) before the pass is saved as a success.

PROPOSAL, additive, on `bosta_connections` and in `SyncSummary`: `outcome`, `stopReason` (`end`, `repeated-page`, `time-budget`, `page-error`), `deliveriesRead`, `pagesRead`, `oldestDeliveryAt`. A row with `history_done = true` saved by the old rule must become "unknown", not stay "complete". Do this with a migration, or by treating a missing `stopReason` as unknown.

### 6.2 Where it shows

| Place | Change |
| --- | --- |
| `web/pages/integrations/health/overview-parts.tsx`, `ProviderHealthPage.tsx` | Replace "All read" for Bosta with the state, count read, oldest date and reason |
| `api/integration/health/center-rules.ts` | PROPOSAL issue category `history-incomplete`, severity warning; add to `contracts/integration-health.ts` and both dictionaries |
| `contracts/sync.ts:6` | A step can only be success, failed or skipped. PROPOSAL: optional `partial: boolean` and `counts` on a step. A new status value could break older consoles |
| `RunHistory.tsx`, `web/layout/SyncStatus.tsx` | Show translated counts; today the summary is an English sentence, also in Arabic |
| `sync-service.ts:399-408` | Stop returning a plain success for a partial Bosta step |
| `web/pages/integrations/BostaCard.tsx` | Green only when complete, amber when partial, blue when already running |

"Partial" here means *old deliveries are missing*. New ones are still up to date, so it must not turn the whole connection red.

---

## 7. Returns: a decision for each item and quantity

### 7.1 Tabs on `/returns`

To receive · To inspect · Decided · Refunds · Summary. "To receive" lists returns on their way **and** orders in `returned_to_sender` with no return yet. A scan box at the top finds the parcel by tracking or order number; the camera reader exists (`web/components/BarcodeScanner.tsx`). Bring in the `ERP-qa` version of this page first, with its labels.

### 7.2 Inspect (`Drawer`)

For each item: name, SKU and quantity received, then four whole-number inputs:

| Decision | Stock effect in this release |
| --- | --- |
| Sellable | + `on_hand` at the chosen location |
| Damaged | recorded on the return, no stock movement |
| Needs repair | recorded on the return, no stock movement |
| Rejected (not accepted from the customer) | recorded on the return, no stock movement |

Keeping the last three out of the stock buckets avoids F3. If the owner wants damaged or repair counts in inventory, first settle how the buckets are meant to add up. Purchase receiving writes `quarantined` in the same one-sided way (`api/inventory/receiving/service.ts`), so it needs the same check.

Rules:

- "Left to decide: {n}" updates live. Save is off until every item reaches 0.
- If fewer pieces came back, the person lowers "Received" and the rest is saved as "Not received".
- Location is required only when something is sellable.
- "Why did it come back?" (customer / courier / us / not known) is required. Note and photo are optional.
- Before saving, one sentence says what will happen. If the location is a Shopify location, it adds that Shopify stock goes up too: a person's on-hand change is sent to the store.

### 7.3 Server rules this screen needs

- One transaction for decisions, stock movements and status. Today they are separate, and an item missing from `variantIdByLine` is skipped while the return still completes.
- The server finds the variant from the order line; the client must not send it.
- Repeating the same save changes nothing.
- PROPOSAL, additive: a `return_line_decisions` table (return line, decision, quantity, location, person, time). `return_lines` has no place for this today.
- `GET /v1/returns/:id` must return SKU and name for each item.

### 7.4 Permissions

Receive, inspect and decide: `inventory:write`. Create, approve and issue a label: `orders:write`. Refunds unchanged. This lets warehouse staff do warehouse work and keeps customer promises with sales and support.

### 7.5 States

Empty "To receive": "No returned parcels to receive". A failed save keeps every number typed. If someone else already decided: "Someone already saved this inspection", then reload.

---

## 8. Final wording

Suggested keys. Put each group in the named page's `i18n.ts`, in both languages. Placeholders match in both. The dictionary test wants Arabic script in each Arabic value and none in English; "Shopify" and "SATURN" stay in Latin letters.

### 8.1 Link state: orders, dashboard, money, delivery

| Key | English | Arabic |
| --- | --- | --- |
| `link.tag` | No linked shipment | مش مربوط بشحنة |
| `link.title` | Shipped in Shopify, no linked shipment | اتشحن في Shopify، ومفيش شحنة مربوطة |
| `link.bodyNumber` | Shopify says this order was shipped with the number below. SATURN hasn't confirmed it with the courier. | Shopify بيقول إن الطلب اتشحن بالرقم اللي تحت. SATURN لسه ما اتأكدش من شركة الشحن. |
| `link.bodyNoNumber` | Shopify says this order was shipped, but gives no tracking number. | Shopify بيقول إن الطلب اتشحن، بس مفيش رقم تتبع. |
| `link.numberLabel` | Tracking number in Shopify | رقم التتبع في Shopify |
| `link.loadFailed` | Couldn't load this order's shipments. | ماقدرناش نحمّل شحنات الطلب. |
| `link.filter` | Shipment link | ربط الشحنة |
| `link.filter.unlinked` | Shipped, no linked shipment | اتشحن ومش مربوط بشحنة |
| `dashboard.att.unlinked` | Shipped orders with no linked shipment | طلبات اتشحنت ومش مربوطة بشحنة |
| `dashboard.att.unlinkedDetail` | {amount} cash on delivery not confirmed | {amount} دفع عند الاستلام مش مؤكد |
| `dashboard.att.partError` | Part of this list couldn't load. | جزء من القائمة ماتحمّلش. |
| `dashboard.att.error` | Couldn't check what needs you. | ماقدرناش نعرف إيه اللي محتاج متابعة. |
| `money.cash.unconfirmed` | Marked shipped, not confirmed | متسجل إنه اتشحن، ومش مؤكد |
| `money.cash.unconfirmedHint` | {n} orders with no linked shipment. Not counted as cash with the courier. | {n} طلب مش مربوط بشحنة. مش محسوبين ضمن الفلوس اللي مع شركة الشحن. |
| `money.cash.withCourierHint` | Only orders with a linked shipment | الطلبات المربوطة بشحنة بس |
| `money.cash.error` | Couldn't load the cash figures. | ماقدرناش نحمّل أرقام الفلوس. |
| `delivery.unlinkedNote` | {n} shipped orders have no linked shipment, so they are not in these figures. | {n} طلب اتشحن ومش مربوط بشحنة، فمش داخل في الأرقام دي. |
| `link.review` | Review them | راجعهم |

### 8.2 Queue

`match.link` and `match.noBosta` already exist in `web/pages/shipping/i18n.ts`: replace their text, do not add a second key. Remove `match.allGood` once nothing uses it.

| Key | English | Arabic |
| --- | --- | --- |
| `match.tab` | Not linked ({n}) | مش مربوط ({n}) |
| `match.view.orders` | Orders without a shipment | طلبات من غير شحنة |
| `match.view.deliveries` | Bosta deliveries without an order | شحنات بوسطة من غير طلب |
| `match.help` | These orders are marked shipped, but SATURN has no shipment for them. Check the number with Bosta, then link it. | الطلبات دي متسجلة إنها اتشحنت، بس مفيش ليها شحنة في SATURN. اتأكد من الرقم مع بوسطة، وبعدين اربطه. |
| `match.newestOnly` | Showing the newest {n} Bosta deliveries. | بنعرض أحدث {n} شحنة من بوسطة. |
| `match.historyPartial` | SATURN hasn't read all older Bosta deliveries, so some matches may be missing. | SATURN لسه ما قراش كل شحنات بوسطة القديمة، فممكن يكون فيه ربط ناقص. |
| `match.col.placed` | Placed | تاريخ الطلب |
| `match.col.number` | Tracking in Shopify | رقم التتبع في Shopify |
| `match.col.result` | Check result | نتيجة المراجعة |
| `match.noNumber` | No number | مفيش رقم |
| `match.filter.hasNumber` | Has a number | فيه رقم |
| `match.search` | Order, phone or tracking number | رقم الطلب أو الموبايل أو التتبع |
| `match.result.none` | Not checked yet | لسه ما اتراجعش |
| `match.result.ok` | Matches | مطابق |
| `match.result.differs` | Found, details differ | موجود، بس فيه بيانات مختلفة |
| `match.result.notFound` | Bosta doesn't know this number | الرقم مش موجود عند بوسطة |
| `match.result.taken` | Linked to order {order} | مربوط بالطلب {order} |
| `match.result.error` | Couldn't check | ماقدرناش نراجع |
| `match.check` | Check with Bosta | راجع مع بوسطة |
| `match.checkNumber` | Check this number | راجع الرقم ده |
| `match.link` | Link | اربط |
| `match.other` | Use another number | استخدم رقم تاني |
| `match.checkSelected` | Check selected ({n}) | راجع المحدد ({n}) |
| `match.linkSelected` | Link matching ones ({n}) | اربط المطابق ({n}) |
| `match.limit` | Up to {max} orders at a time. | لحد {max} طلب في المرة. |
| `match.differs.title` | Some details are different | فيه بيانات مختلفة |
| `match.differs.body` | Link only if you are sure this parcel belongs to order {order}. | اربط بس لو متأكد إن الشحنة دي بتاعة الطلب {order}. |
| `match.differs.phone` | Phone number is different | رقم الموبايل مختلف |
| `match.differs.cod` | Cash amount: order {order}, Bosta {bosta} | المبلغ: في الطلب {order}، وعند بوسطة {bosta} |
| `match.differs.reference` | Bosta's reference names another order | المرجع عند بوسطة لطلب تاني |
| `match.differs.confirm` | Link anyway | اربط برضه |
| `match.results.title` | {linked} linked, {skipped} skipped, {failed} failed | {linked} اتربط، {skipped} اتساب، {failed} فشل |
| `match.empty` | Every shipped order has a linked shipment. | كل الطلبات اللي اتشحنت مربوطة بشحنات. |
| `match.emptyFiltered` | No orders match these filters. | مفيش طلبات بالفلاتر دي. |
| `match.error` | Couldn't load these orders. | ماقدرناش نحمّل الطلبات دي. |
| `match.noBosta` | Bosta isn't connected, so numbers can't be checked. | بوسطة مش مربوطة، فمش هنقدر نراجع الأرقام. |
| `match.noPermission` | You can view this list but not change it. | تقدر تشوف القائمة بس مش تعدّل فيها. |

### 8.3 Record what happened

| Key | English | Arabic |
| --- | --- | --- |
| `outcome.title` | Record what happened to order {order} | سجّل اللي حصل للطلب {order} |
| `outcome.open` | Record what happened | سجّل اللي حصل |
| `outcome.what` | What happened? | إيه اللي حصل؟ |
| `outcome.delivered` | Delivered to the customer | اتسلّم للعميل |
| `outcome.returned` | Came back to us | رجع لنا |
| `outcome.unknown` | Don't know yet | لسه مش معروف |
| `outcome.date` | When? | إمتى؟ |
| `outcome.source` | How do you know? | عرفت منين؟ |
| `outcome.source.site` | Courier's website | موقع شركة الشحن |
| `outcome.source.courier` | The courier told us | شركة الشحن قالت لنا |
| `outcome.source.customer` | The customer told us | العميل قال لنا |
| `outcome.source.here` | The parcel is with us | الشحنة عندنا |
| `outcome.source.other` | Other | حاجة تانية |
| `outcome.note` | Note | ملاحظة |
| `outcome.noteRequired` | Write a short note, at least {min} characters. | اكتب ملاحظة قصيرة، {min} حروف على الأقل. |
| `outcome.deliveredInfo` | This does not mark the money as collected. | ده مش معناه إن الفلوس اتحصّلت. |
| `outcome.returnedInfo` | Stock doesn't change now. Receive and inspect the parcel in Returns. | المخزون مش هيتغير دلوقتي. استلم الشحنة وافحصها من المرتجعات. |
| `outcome.unknownInfo` | Your note is saved and the order stays in this list. | ملاحظتك هتتحفظ والطلب هيفضل في القائمة. |
| `outcome.shopifyInfo` | The new status may also be sent to Shopify. | ممكن الحالة الجديدة تتبعت كمان لـ Shopify. |
| `outcome.save` | Save | احفظ |
| `outcome.saved` | Saved for order {order} | اتحفظ للطلب {order} |
| `outcome.error` | Couldn't save. Nothing was changed. | ماقدرناش نحفظ. مفيش حاجة اتغيرت. |

### 8.4 Bosta sync

| Key | English | Arabic |
| --- | --- | --- |
| `bostaSync.complete` | Complete | كاملة |
| `bostaSync.partial` | Partial | ناقصة |
| `bostaSync.failed` | Failed | فشلت |
| `bostaSync.running` | Running now | شغالة دلوقتي |
| `bostaSync.never` | Not run yet | لسه ما اشتغلتش |
| `bostaSync.unknown` | Not known | مش معروف |
| `bostaSync.read` | {n} deliveries read | اتقرا {n} شحنة |
| `bostaSync.oldest` | Oldest one read: {date} | أقدم شحنة اتقرت: {date} |
| `bostaSync.reason.repeated` | Bosta sent the same page again, so older deliveries weren't read. | بوسطة بعتت نفس الصفحة تاني، فالشحنات الأقدم ما اتقرتش. |
| `bostaSync.reason.time` | Time ran out. The next sync continues. | الوقت خلص. المزامنة الجاية هتكمل. |
| `bostaSync.reason.error` | An older page couldn't be read. The next sync tries again. | فيه صفحة قديمة ما اتقرتش. المزامنة الجاية هتحاول تاني. |
| `bostaSync.counts` | {checked} checked, {linked} linked, {updated} updated, {unmatched} not matched | {checked} اتراجع، {linked} اتربط، {updated} اتحدّث، {unmatched} من غير طلب |
| `bostaSync.toast.complete` | Bosta is up to date. | بوسطة متحدّثة. |
| `bostaSync.toast.partial` | New deliveries are up to date. Some older ones weren't read. | الشحنات الجديدة متحدّثة. فيه شحنات أقدم ما اتقرتش. |
| `bostaSync.toast.busy` | A Bosta sync is already running. | فيه مزامنة لبوسطة شغالة دلوقتي. |
| `bostaSync.toast.failed` | Couldn't sync with Bosta. | ماقدرناش نزامن مع بوسطة. |
| `hc.issue.history-incomplete` | Older Bosta deliveries are missing | شحنات بوسطة القديمة ناقصة |
| `hc.issueHelp.history-incomplete` | New deliveries still arrive. Some older shipped orders may show no linked shipment. | الشحنات الجديدة بتوصل عادي. ممكن طلبات قديمة تظهر من غير شحنة مربوطة. |

### 8.5 Returns

| Key | English | Arabic |
| --- | --- | --- |
| `returns.tab.receive` | To receive | مستني الاستلام |
| `returns.tab.inspect` | To inspect | مستني الفحص |
| `returns.tab.decided` | Decided | اتحدد مصيره |
| `returns.scan` | Scan or type a tracking or order number | امسح أو اكتب رقم التتبع أو الطلب |
| `returns.receive` | Receive parcel | استلم الشحنة |
| `returns.receiveEmpty` | No returned parcels to receive. | مفيش مرتجعات مستنية استلام. |
| `returns.inspectEmpty` | Nothing to inspect. | مفيش حاجة مستنية فحص. |
| `inspect.open` | Inspect | افحص |
| `inspect.title` | Inspect the return for order {order} | فحص مرتجع الطلب {order} |
| `inspect.received` | Received | اللي وصل |
| `inspect.sellable` | Sellable | سليم ويتباع |
| `inspect.damaged` | Damaged | تالف |
| `inspect.repair` | Needs repair | محتاج تصليح |
| `inspect.rejected` | Rejected | مرفوض |
| `inspect.rejectedHint` | We don't accept this return | مش هنقبل المرتجع ده |
| `inspect.notReceived` | Not received: {n} | ما وصلش: {n} |
| `inspect.left` | Left to decide: {n} | باقي تحدد: {n} |
| `inspect.tooMany` | You entered {n} more than was received. | كتبت {n} زيادة عن اللي وصل. |
| `inspect.location` | Put sellable items in | السليم يتحط في |
| `inspect.locationRequired` | Choose a location for the sellable items. | اختار مكان للقطع السليمة. |
| `inspect.cause` | Why did it come back? | رجع ليه؟ |
| `inspect.cause.customer` | Customer | بسبب العميل |
| `inspect.cause.courier` | Courier | بسبب شركة الشحن |
| `inspect.cause.us` | Us | بسببنا |
| `inspect.cause.unknown` | Not known | مش معروف |
| `inspect.photo` | Photo (optional) | صورة (اختياري) |
| `inspect.summary` | {n} will go back to stock at {location}. {other} will not. | {n} هيرجعوا للمخزون في {location}. و{other} مش هيرجعوا. |
| `inspect.summaryNone` | Nothing will go back to stock. | مفيش حاجة هترجع للمخزون. |
| `inspect.shopify` | Stock in Shopify goes up too. | المخزون في Shopify هيزيد كمان. |
| `inspect.save` | Save decisions | احفظ القرارات |
| `inspect.saved` | Decisions saved. {n} back in stock. | القرارات اتحفظت. {n} رجعوا للمخزون. |
| `inspect.conflict` | Someone already saved this inspection. | حد تاني حفظ الفحص ده قبلك. |
| `inspect.error` | Couldn't save. Nothing was changed. | ماقدرناش نحفظ. مفيش حاجة اتغيرت. |

### 8.6 Missing exception labels

| Code | English | Arabic |
| --- | --- | --- |
| `DELIVERY_EXCEPTION` | Problem during delivery | مشكلة في التوصيل |
| `DELIVERY_ESCALATION` | Delivery needs a manager | توصيلة محتاجة تدخل المدير |
| `SHOPIFY_CANCELLED_AFTER_DISPATCH` | Cancelled in Shopify after it was shipped | اتلغى في Shopify بعد ما اتشحن |
| `EXCHANGE_OUT_OF_STOCK` | Exchange item is out of stock | قطعة الاستبدال مش متوفرة |

---

## 9. What to take from Madar, in SATURN's own style

The Madar workspace in the study was empty, so its behaviour with real volume is UNKNOWN. These are ideas read from its documents and screens.

| Madar idea | In SATURN | When |
| --- | --- | --- |
| A named place for each kind of trouble | The queue tab; Returns "To receive" | now |
| Recheck and retry on selected rows | Check selected, link matching | now |
| Result for each item in a sync | Result list for bulk; per-delivery sync results | now / later |
| Condition, cause and quantity on returns | Section 7 | now, if capacity allows |
| One large scan box | Returns "To receive" | with section 7 |
| A definition on every figure | Start with the four cash tiles, using `StatCard` `hint` | now / later |
| "How this page works" | One shared button and drawer | later |

**Leave out:** 21 order statuses, a row of cards above every table (it pushes the orders halfway down), and deleting held orders.

**SATURN is already stronger in:** command search (⌘K), role-based home pages, filters kept in the URL, exact summaries for the filtered orders, reduced-motion support, and showing old data with a notice instead of a blank page where `StaleDataNotice` is used.

---

## 10. Order of work

**This release**

1. False all-clears and endless skeletons: F5, F7, F10, F14.
2. Bosta sync state (section 6). Do it before linking, so a missing match can be explained.
3. The shared unlinked rule, then tag, filter, order page card, dashboard row, money split, delivery note.
4. Queue: tab in URL, new columns, check, then link. Record what happened.
5. Returns safety: refuse the empty decision (F1), and stop unsellable goods reaching sellable stock (F2, F3).

If time is short, step 5 can ship as server refusals plus removing the "Move to Outcome decided" button. Returns then wait at "Inspected", which is honest. The full inspection screen can follow, because it needs a migration, a permission change and a new table.

**Later:** full inspection if not done above, refused parcels into returns, "lost" as an outcome, the 150 finished orders without a link, exceptions upgrade, menu merge, Arabic wording pass, P3 items.

---

## 11. Tests to add

| Area | Test |
| --- | --- |
| Matching panel (web) | failed, loading and empty are three different screens; "Every shipped order…" appears only after success |
| Shipping page (web) | `?tab=matching` opens the tab; the count shows |
| Orders table (web) | tag present for unlinked, absent for linked, on table and phone card |
| Order shipping card (web) | failed request shows the error; saved number shows; no number hides "Check" |
| Attention list (web) | both failed → error; one failed → rows plus notice |
| Delivery and board (web) | failure shows retry |
| Money (web) | four tiles; unconfirmed never added to the others; hidden at zero |
| Bosta card (web) | complete, partial, busy and failed give four different messages |
| Unlinked rule (API, DB) | with and without a shipment, each status, second organization isolated; list, dashboard, money and queue counts agree |
| Check (API) | writes nothing; reference, phone and COD compared; missing value is not a match |
| Link (API) | re-check on the server; differing rows refused in bulk; 51 refused; number on another order refused; audit written |
| Outcome (API) | reason and note required; delivered does not mark collected; returned adds no stock; permission enforced |
| Bosta sync (API) | repeated page → partial; short last page → complete; older page error → partial; first page error → failed |
| Health rules (unit) | `history-incomplete` raised for partial, cleared by complete |
| Returns (API, DB) | inspected → dispositioned refused without decisions; only sellable changes `on_hand`; damaged does not lower availability; quantities must add up; repeated save changes nothing; failure rolls everything back; warehouse role allowed |
| Dictionaries | existing tests cover the new keys |

---

## 12. Not checked, and open questions

- **UNKNOWN:** Bosta's rate limit; whether it can still return deliveries from June and July 2025; whether marking an order delivered in Shopify notifies the customer; whether the real store accepts writes now.
- **Owner decisions:** who may record an outcome by hand; whether damaged and repair items should appear in inventory counts.
- **HYPOTHESIS:** the four cash tiles line up at every width. Needs a browser check in English and Arabic.
- The live counts and amounts come from the brief. They were not re-read.
- The Arabic is a draft in plain Egyptian. The owner should read it once before release.
