# Madar: order statuses and workflows

Labels and method: [MADAR_SYSTEM_DISCOVERY.md](MADAR_SYSTEM_DISCOVERY.md). Guides are at `https://getmadar.net/en/documents/<name>`. No workflow was run.

## 1. All 22 order statuses

Names: SCREEN (`/ar/orders`, the status cards) and GUIDE (`orders`). Meanings and movers: GUIDE (`orders`, `warehouse`, `call-center`, `automations`, `integrations`). Next steps marked * are INFERRED; the others are stated in a guide. A full transition table was never shown.

### While confirming (11)

| Status | Meaning | Who or what sets it | Next |
| --- | --- | --- | --- |
| New | Not handled | Store import, form, upload | Under review, any call result |
| Under review | Needs a decision | Team | Confirmed, Cancelled, a call result |
| Postponed | Call again on a chosen date; admin is reminded in the app and by email | Agent; customer's reply in an automation | Any call result* |
| No answer | Customer did not pick up | Agent | Retry plan; final status when tries run out |
| No answer, following up | Same, now with an agent | **Automatic** when the order is assigned; goes back if taken away | Any call result* |
| Wrong number | Phone is wrong | Agent | Any call result after a fix* |
| Out of delivery area | Address not served | Agent | Any call result after a fix* |
| Duplicate | Ordered twice | Agent, or automatic inside a time window | Any call result* |
| Confirmed | Customer agreed | Agent, customer's WhatsApp reply, automation | Distributed; Cancelled |
| Cancelled | Customer cancelled; reason required | Agent, customer, automation | Can be assigned for one more call |
| Cancelled, following up | A cancelled order handed to an agent | **Automatic** on assignment | Confirmed, Cancelled* |

### In the warehouse (5)

| Status | Meaning | Who or what sets it | Next |
| --- | --- | --- | --- |
| Distributed | Has a courier account; shipment made; label not printed | Assigning a courier | Printed; Rejected |
| Printed | Label printed | Printing. A reprint changes nothing | Preparing; Rejected |
| Preparing | Items being scanned | **First** item scan | Ready to ship; Rejected |
| Ready to ship | Packed | **Last** item scan, or printing when the warehouse is skipped | Shipped |
| Rejected | Stopped, with a reason | Warehouse staff | One guide: final. Another: may be confirmed again |

### After shipping (6)

| Status | Meaning | Who or what sets it | Next |
| --- | --- | --- | --- |
| Shipped | With the courier | Confirming the outgoing file; stock falls then | Delivered, Failed delivery, Return preparing |
| Delivered | Customer has it | **The courier's message, by itself** | Collection; Return preparing |
| Failed delivery | Courier could not deliver | UNKNOWN. Failed attempts from the courier update the *shipment*, not the order | Distributed again (stated); Return preparing |
| Return preparing | Return recorded, not yet in a return file | Return scan* | Returned, Partially returned |
| Returned | Everything came back | Saving a return file | Can be assigned to an agent for resale |
| Partially returned | Some items came back | Saving a return file | Same |

Businesses may add their own statuses (name and colour). Built-in ones cannot be deleted.

### Guards between statuses

| Guard | Label |
| --- | --- |
| Only *Confirmed* or *Failed delivery* orders can go to a courier, and only without an active shipment | GUIDE |
| From *Distributed* to *Partially returned* (nine statuses), automations may not change the status. It is checked when the step runs, not when the run started | GUIDE |
| Agents lose the order once the warehouse starts on it | GUIDE |
| A delivered order in a closed month is locked | GUIDE |
| Deleting is allowed only for early, stopped or just-distributed orders | GUIDE |

**SATURN:** 12 statuses and an enforced transition table (`packages/domain/src/order-state-machine.ts`). It is stricter and easier to learn. Call results, packing progress and courier results live in their own records, which is the better model. **Keep it.** One gap: every way out of `label_created` is `shipped`, so an unshipped parcel with a label cannot be cancelled.

## 2. Workflows

The basic path of each (inputs, success, failure) is in the earlier [workflow analysis](../../research/madar-competitive-analysis/MADAR_WORKFLOW_ANALYSIS.md). Below is what is new or deeper.

### W1. Share orders and call customers

Evidence: `call-center`, `settings` (GUIDE); five tabs (SCREEN, MO-04).

| Step | Detail |
| --- | --- |
| Share by hand | Give a number to each person, oldest orders first, or choose exact orders |
| Share evenly | Each order goes to whoever has fewest open orders; before and after is shown first |
| Share by rule | By product, city, store, value, payment state, or all. Lowest priority number wins; ties go to the older rule |
| Method | Turns, or fewest active orders |
| Timing | Off, at once, after a wait, or collected now and assigned at a set hour |
| Failed call | Starts Day 1. Each day has its own number of tries and gap; a day may be skipped. The order stays with the same person, locked until the next try |
| Skip | Counts as a try and shows how many are left, or ends the work and tells the admin |
| Tries used up | Order moves to a chosen final status and leaves the agent |
| Transfer | Now or at a daily hour; balance, all, a number or a percent. Contacted orders stay unless chosen |
| Missed schedule | Runs up to 60 minutes late, then is skipped and reported |

**Meaning:** the system remembers the next call. **Limit:** it does not know who is on leave.

**SATURN:** `C/sales/confirmations/service.ts`: open list, up to 3 messages 4 hours apart, then "needs agent"; work locks stop two people touching one task (`C/support/work-locks/service.ts`). **Missing:** owner, next-call time, per-day plan. **Reuse:** leads already have assignment, fair rotation, reassignment after silence, and workload (`C/customers/leads/service.ts:122,254,418`). **Confidence:** high.

### W2. Give an order to a courier

Evidence: `warehouse`, `integrations` (GUIDE); courier and rules pages (SCREEN).

1. The assign window sorts orders into *all*, *needs fix* and *ineligible*. Missing city, district or parcel size is fixed there.
2. A rule or a person picks a named **account**, not only a company.
3. Madar creates the shipment, saves the tracking number, sets *Distributed*. If it fails, no local shipment is kept.
4. **Timeout:** the guide tells staff to check with the courier before retrying.
5. Unconnected couriers can be chosen by hand; nothing is sent.

Rules: equal split, payment method, order total, store, city, product (all or any item). Lowest number first; first match wins. A test box takes sample orders and saves nothing. The rules page says they are mainly used **inside automations** (SCREEN), so a rule alone may not route anything.

**SATURN:** Bosta only, with a safer timeout guard (`C/integration/integrations/bosta/create-guard.ts`). `C/sales/routing/service.ts` holds a scoring function for courier and location. **Missing:** fix-in-place before sending, second courier, account choice. **Confidence:** high.

### W3. Pack by scanning

Evidence: `warehouse` (GUIDE), MO-11 (SCREEN). Scan the order, then each piece. One scan counts one piece. A wrong or extra piece is refused, sounds different, and is written to an error log that prints as PDF. Half-packed orders keep their progress. A reject needs a reason (damaged, out of stock, data error, duplicate, or typed).

**SATURN:** scan-checked packing with an optional photo (`C/inventory/warehouse/service.ts:287`). **Missing:** a report of wrong scans by product, which points to bad barcodes or shelves. Small, P3.

### W4. Hand parcels to the courier

Evidence: `warehouse` (GUIDE), MO-11.

1. Scan parcels. Only *Ready to ship* is accepted.
2. Parcels are grouped by courier. Each group becomes **one file**.
3. On confirm: stock is checked, then reduced; orders become *Shipped*; the file is made. If any check fails, no file.
4. Print it and have it signed. It can be printed again; each print is noted.

**SATURN:** `handover` marks packed orders with a time and lists the ones not packed (`C/inventory/warehouse/service.ts:365`). It does not check the courier, move the order, or make a file. **Recommended:** a `handover` record with courier, person, time and parcels; refuse a wrong courier, or a parcel with neither a linked shipment nor a courier named by hand; print a sheet; store the signed photo. Leaving the warehouse should be **evidence** beside the status, not a new status. **Confidence:** high.

### W5. Receive returned and refused parcels

Evidence: `warehouse`, `products` (GUIDE); return page (SCREEN).

1. Choose courier and receiving warehouse; scan the parcels. Allowed from *Shipped*, *Delivered* or *Failed delivery*, so **refused parcels and customer returns share one door**.
2. For each item choose a condition: *intact*, *opened or used*, *damaged or missing parts*.
3. Enter how many to restock. For damaged items say who caused it: customer or courier.
4. Save. A return file is made; restocked units go to the shelf; damaged units are counted against the customer or the courier; the order becomes *Returned* or *Partially returned*.

UNKNOWN: whether one item line can hold two conditions; repair; undo.

**SATURN and the owner's rule:**

| Point | Madar | SATURN today | Owner's rule |
| --- | --- | --- | --- |
| Refused parcels | Same door | **No route** from `returned_to_sender` (`order-state-machine.ts`, `RETURNABLE_STATES`) | Received, inspected, decided |
| Result per item | Condition and quantity | One for the whole return, and the screen skips it | Sellable, damaged, needs repair, rejected; split quantities |
| Stock | Restock quantity only | "Refurbish", "outlet", "liquidate" also add sellable stock | Only sellable |
| Cause | Customer or courier | Not recorded | Not stated; worth adding |
| Proof | Return file | None | – |

The design in `docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md` section 8 already covers the owner's rule and is stricter than Madar. From Madar, add only an optional `caused_by` (customer, courier, us, unknown) and one large scan box. **Confidence:** high.

### W6. Collect money

Evidence: `accounts` (GUIDE); both collection pages (SCREEN).

| | Detail |
| --- | --- |
| Open list columns | Courier, shipping charged to the customer, amount due, amount uncollected, delivery date, state |
| Collected list columns | Collection date, delivery date, customer shipping fee, total, **net collected**, **actual fee**, **over-collected**, collecting courier, receiving cash box |
| Collect | Net received, actual fee, cash box, date, method, courier (or none) |
| Starting values | Net = total minus customer shipping; fee = customer shipping. Staff must correct them |
| Rule | Net + fee must cover the open amount, otherwise the button is off |
| By file | Excel template, one row for each open order; a file with mistakes comes back with the bad rows marked |
| Chase | Sort by days since delivery |

**Meaning:** quick for a small shop. **Weakness:** "collected" mixes three facts: the customer paid, the courier reported it, the money reached us.

**SATURN:** statement lines are kept as what the courier **reports**, and the payment is their sum, so part payment stays open (`C/finance/settlements/collections.ts`, migration `20261229000100`). There is no record of the transfer actually received. **Recommended:** keep SATURN's model; later add a *courier payout* record (date, amount, account) matched to statements. **Reject** default fees. **Confidence:** high.

### W7. Cash boxes and month close

Evidence: `accounts` (GUIDE); safes, supplier accounts, month close (SCREEN).

- Boxes: cash, bank, wallet, or cash held by an employee. Each movement keeps the balance before and after, the person and its source.
- Money cannot leave a box that lacks it, commission included. Mistakes are reversed by an opposite entry.
- Month close shows sales, product cost, expenses, returns cost, net profit. Columns: period, sales, cost, expenses, returns, final balance. Two periods can be compared.
- The overview offered to close month 11 on 29 December, so the last finished month is suggested (SCREEN).
- A supplier's period can be closed separately.

**SATURN:** monthly business costs and a profit chain (`C/finance/finance/service.ts`); no cash ledger, no lock. **Recommended:** later, and only after collection is right. Lock by **refusing back-dated changes and posting a dated correction**, so a late return is still possible. **Confidence:** high for screens, medium for behaviour.

### W8. Suppliers and purchases

Evidence: `purchases` (GUIDE); both lists (SCREEN).

`Draft → Pending → Accepted → Closed`, or `Rejected`.

- **Only acceptance** changes anything: stock up, cost becomes the weighted average, paid part leaves the chosen box, the rest is owed. Its effect is shown first.
- Suspending or rejecting an accepted invoice undoes all of it while the period is open. What happens if units were already sold is UNKNOWN.
- Supplier returns do the same in reverse.
- Each invoice has a change log. Large invoices are edited row by row.
- Guide's own warning: a forgotten pending invoice is the most common cause of wrong stock.

**SATURN:** see gap row 12. **Confidence:** high for the description.

### W9. Store orders that could not be imported

Evidence: `orders`, `integrations` (GUIDE); MO-08 (SCREEN).

- The order is held with its reason and number of tries. Staff link a missing SKU on that line, or add stock, then retry one, several or all eligible, oldest first.
- The result says how many were created, still need repair, or are blocked by the account.
- States: *pending*, *retrying*, *failed*, *successful*. Pending and failed may be deleted, up to 200 at once.

**SATURN:** more automatic. Webhooks go through a durable inbox with 8 tries over several hours (`C/integration/webhook-inbox/rules.ts`), history import retries failures, and an unknown SKU makes an archived placeholder instead of blocking the order. **Missing:** a place where non-admin staff can see and fix what is stuck. **Reject** deleting held store orders: hide with a reason and keep the record. **Confidence:** high.

### W10. Sync history and undo

Evidence: `integrations` (GUIDE), page (SCREEN, empty).

Each run lists its items; each item shows before and after, tries and the provider's reason. Error kinds: access, not found, too many requests, refused, no response.

| Undo rule | |
| --- | --- |
| Quantity | Applies the opposite **difference** to the current stock, never the old number. Skipped if the result is below zero |
| Other fields | Only if nothing changed since |
| Added variant | Removed only if unchanged |
| Imports, new products | No undo |
| Unclear result | Marked for a person |
| Permission | Its own |

**SATURN:** `sync_runs` stores a result for each **step**, not each product; Health Center shows runs and failed edits. **Recommended:** item-level changes first; undo later with exactly these rules, through the edit queue. **Confidence:** medium, undo was not seen.

### W11. Issues

Evidence: `issues` (GUIDE); board (SCREEN). Eight columns: open, in progress, waiting for employee, customer, courier or warehouse, solved, cancelled. An issue has type, priority, order, team, people and a target time that sets its deadline; past it, the issue is marked late even if solved later. Only assigned people and the admin see it. AI handoffs and automations can open one.

**SATURN:** exceptions with due times and reason codes (`C/sales/orders/exception-service.ts`), tickets, work locks. **Take:** "waiting for whom" as a field on exceptions. **Reject:** a second free-form board.

### W12. Alerts and history

Evidence: guides and page counts.

- Told to people: rule assigned an order, scheduled transfer result, tries used up, postponed order due (app and email), retry failed, issue assigned, product created.
- History is kept per area: order status history, warehouse log (person, time, result), invoice log, issue activity, cash movements. One page for everything was not found.

**SATURN:** one audit page with before and after. Stronger. **Missing:** a message when sync fails (S-15, from the earlier study).

### W13. Import and export

| Direction | Madar | SATURN |
| --- | --- | --- |
| Orders in by file | Yes | No |
| Collections in by file | Template, checked file comes back with marked rows | Statement reader for several layouts, paid/short/over/unpaid |
| Lists out | The filtered list on almost every page | Orders, products, stock, customers: everything, no filter (`C/analytics/exports/service.ts:40`) |
| Reports out | PDF and Excel | Excel and CSV |
