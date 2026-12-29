# Madar: workflows

Labels and codes: [MADAR_SYSTEM_OVERVIEW.md](MADAR_SYSTEM_OVERVIEW.md). Unless a row says otherwise, everything here is **Documented but not observed**. All 22 order statuses are in the [first study](../../reverse-engineering/madar/MADAR_WORKFLOW_CATALOG.md).

## W1. Call centre

Source: `G:call-center` and `G:settings`, 2026-12-29. The five tabs and three buttons are Verified (S:03).

### Assignment states

| State | Meaning |
| --- | --- |
| Free | No employee; can be shared out |
| Active | With an employee who can work on it now |
| Locked | With an employee, waiting for the next try |
| Finished | A final result was recorded |
| Expired | Taken back automatically after the set hours |
| Taken back | Removed by hand |
| Transferred | Moved to another employee |

One order has one active employee at a time.

### What can be assigned

- New, under review, confirmed, postponed, no answer, wrong number, duplicate, cancelled, out of area, rejected, failed delivery, returned, partially returned, return preparing, and any status the business made. Others are skipped.
- Assigning a *cancelled* or *no answer* order changes it to its "follow-up" twin. Taking it back restores it.

### Ways to assign

| Way | Rule |
| --- | --- |
| Manual | Type a number for each person (or 10, 25, 50, all). *New* orders are preselected, whatever their date. **Oldest first.** Or pick exact orders |
| Smart | Tick people, type a number or all. Each order goes to whoever has the **fewest open orders**. Before and after are shown first. Asking for more than are waiting distributes **nothing** |
| By rule | One condition: all, products (at least one), cities, stores, value range, payment state |
| Rule limits | Hours, days, date period. Cairo time unless the rule says otherwise. The last day counts until midnight |
| Which rule wins | **Lowest priority number**; if equal, the older rule |
| No active employee in the rule | Treated as no match; the next rule is tried. If none, the order stays free. Activating someone later does not assign it |
| Method: round robin | Next person after the last one served |
| Method: least active | Fewest current orders; if equal, whoever has waited longest since their last order |
| Orders already waiting | Rules run when an order **arrives**. An older order needs manual sharing (MD-10) |
| Global switch | Off (rules do nothing), immediate, or delayed. The guide suggests delayed when customers confirm by WhatsApp first |

To open assigned orders, an employee needs the *confirm order* permission.

### Collect now, assign at a set time

1. A rule holds matching orders that arrive in its window. The window may cross midnight; the assignment time must be outside it.
2. At that time they are shared among the rule's active employees, with one summary message.
3. If none is active, the other rules are tried; then the order stays free.
4. Held orders still look unassigned elsewhere. One assigned by hand meanwhile is skipped.
5. Switching off the time releases them at once through the same rule. Switching off or deleting the rule releases them through the other rules.
6. A global delay, if set, runs first.

### Tries and the next call

| Rule | Detail |
| --- | --- |
| Plan | Uniform, or custom by day. Each day has its own number of tries and interval, or is skipped |
| Day 1 | Starts at the **first failed contact**, which counts toward the limit if Day 1 is on |
| Between tries | The order is locked and **stays with the same employee** |
| Clock | Cairo time, all day. There is **no working-hours window** |
| What schedules a try | Only the statuses chosen as retry statuses |
| Out of tries | Assignment finishes; the order moves to the chosen final status; the admin may be told |
| Retries turned off | Waiting tries are cancelled. Each order becomes available at once for **one final manual contact** |
| Default | The settings guide mentions 3 retries and immediate assignment as defaults |
| What the employee sees | Day, tries used and left, next try time |

The exact time of the first try on Day 2 is **Unknown**.

### Results

| Result | Effect |
| --- | --- |
| Retry status, such as no answer | Next try is set; the order locks |
| Postponed | Needs a new call date and a time to remind the admin. Reminder in the app and by email |
| Confirmed | Assignment ends; the order goes on to the warehouse |
| Cancelled | **Reason required**; assignment ends |
| Other allowed status (wrong number, duplicate, out of area…) | Ends unless it is set as a retry status (**Inferred**) |
| Skip, counted as a try | Stays with the employee until the next time. If it was the last try, the order finishes with the final status |
| Skip and finish | Work ends, **status unchanged**, admin told |
| Price edit during the call | Unit price, fees, discount or final amount; the difference is stored as a fee or discount. Needs update permission. Save or discard before skipping |

Whether a free-text call note, call length or recording exists is **Unknown**.

### Taking back and transferring

| Rule | Detail |
| --- | --- |
| Take back after hours | Optional. Applies to manual and automatic assignments. Sends a message |
| How much to transfer | Balance, all, a number, or 1–100% |
| Not moved by default | Orders already contacted or waiting for a try. A tick box moves them, and **tries and waiting time continue** |
| Which first | The **last** orders in the giver's queue |
| Effect | Order status unchanged; the take-back hours start again |
| Scheduled transfer | Time and days, on/off. Inactive receivers are skipped; if none is left nothing moves and you are told |
| Late run | Up to 60 minutes late still runs; after that it is skipped and reported |
| Leave | Madar does not know who is on leave; people must be removed from rules by hand |
| Warehouse starts | The employee can no longer change the order, and it leaves their list |

### Messages

Admins: a rule assigned an order, a scheduled transfer ran, a final result was recorded. Employee: their order's status changed.

## W2. Stuck store orders

1. An import that fails is held with its reason (no matching SKU, no stock, order limit, wallet or subscription).
2. Staff open it, link an SKU or create a product, and add stock.
3. Recheck or retry: one, selected or all eligible, **oldest first**. The result counts created, still broken, and blocked by the account.
4. Only waiting and failed orders can be deleted, 200 at once, for good. Retrying or successful ones cannot.
5. An order blocked by the account can be repaired while it is locked. Manual, uploaded or API orders refused for that reason are **not** held; submit them again.

Page Verified (S:07); steps from `G:orders`. How the list warns staff beyond a "retry failed" message: Unknown.

## W3. Confirmed order to handover

Source `G:warehouse`; outgoing screen Verified (S:12).

| Step | Rules | Result |
| --- | --- | --- |
| Assign courier | Fix name, phone, address, city, zone, district or size in the window. An order with an active shipment is refused. A courier not connected can be chosen; nothing is sent | Distributed |
| Print | A reprint only logs itself | Printed; ready to ship in direct mode |
| First correct scan | Scan order, then each piece. A sound for right, another for wrong | Preparing |
| Wrong or extra piece | Refused and written to the error log | No change |
| Stop halfway | Progress is kept | Preparing |
| Last scan | – | Ready to ship |
| Reject | Reason: damaged, out of stock, data error, duplicate, or typed | Rejected |
| Outgoing scan | Order code or tracking number; only ready orders; sorted into the courier's column | On the list |
| Confirm outgoing | One courier per file. **Short stock means no file** | Shipped; stock falls; PDF to sign |

Undoing a confirmed handover, weight checks and pack photos: Unknown.

## W4. Returns

1. Choose courier and receiving warehouse; scan parcels.
2. For each item: intact, opened or used, or damaged/defective/missing parts; how many to restock; who caused damage.
3. Save: restock rises, damage is counted against the cause, the order becomes returned or partially returned, a PDF is made.

Splitting one line between two conditions: Unknown.

## W5. Courier money

Source `G:accounts`; list Verified (S:14).

1. Open uncollected orders; filter by courier account or delivery date.
2. For each order enter net received, actual fee, safe, date, method, courier or none.
3. The form starts with net = total − customer shipping, and fee = customer shipping. **Both are guesses until edited.**
4. Net + fee must cover the uncollected amount, or the button stays off and shows the shortfall.
5. By file: one row per open order with reference, net and fee. An empty courier uses the shipment's, then the order's. One wrong row returns an error workbook to fix and upload again.

There is no step that matches one bank transfer to many orders (**Inferred**: none found).

## W6. Safes and month close

| Rule | Detail |
| --- | --- |
| Types | Cash, bank, wallet, cash held by an employee |
| Movements | Opening, deposit, collection, purchase return, transfer in, refund; and purchase, expense, supplier payment, withdrawal, transfer out, bank fee |
| Movement states | Applied, waiting (such as an uncleared cheque), reversed |
| Overdraft | Refused, commission included |
| Correction | Opposite movement; history stays |
| Close | Review revenue and expenses → settle suppliers → confirm |
| After close | A month closes once. Orders and invoices in it cannot change status. No reopening is described |

A late return in a closed month: Unknown.

## W7. Purchases, sync and others

No change from the [first study](../../reverse-engineering/madar/MADAR_WORKFLOW_CATALOG.md) (W8, W10 to W13). Added detail: a draft purchase made from a store import has no supplier or safe and pays nothing (`G:purchases`).
