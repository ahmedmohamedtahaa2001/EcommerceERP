# Madar: module inventory

Labels and codes: [MADAR_SYSTEM_OVERVIEW.md](MADAR_SYSTEM_OVERVIEW.md). Pages are under `https://getmadar.net/ar`. For every list's paging and export, see the earlier product inventory (`MO-33`): search, filter, columns, export, 6/12/24/48 rows.

## Call centre

| Part | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Purpose | Decide who calls whom, and follow each call to a result | Verified | S:03, `G:call-center` |
| Tab 1, manual | Cards: new, confirmed today, cancelled today. Columns: employee, status, active, locked, confirmed today. Buttons: distribute, transfer | Verified (no employees) | S:03 |
| Tab 2, assignment automations | Columns: name, description, condition, method, status, priority, employees. Filter by condition, method, status, date. Create, edit, pause, delete, export | Partially verified: tab seen, contents from guide | MO-04, `G:call-center` |
| Tab 3, assigned orders | Cards: active assignments, employees with orders, locked. Select, transfer or take back. Status **cannot** be changed here | Partially verified | MO-04, `G:call-center` |
| Tab 4, scheduled | Orders held until a set time. Columns: order, total, status, rule, collected, scheduled for, assignment status. "Assign now" for one or many | Partially verified | MO-04, `G:call-center` |
| Tab 5, transfers | Schedules (from, to, how much, time, days, next run, last result, on/off) and history (before, −/+, after, who started it) | Partially verified | MO-04, `G:call-center` |
| Assign settings | Off, immediate or delayed (minutes, hours, days); take back after a number of hours | Partially verified: button seen | S:03, `G:call-center` |
| Agent's list, "Orders assigned to you" / My Work | Start work, tries used, next try, price edit, skip, result | Documented but not observed | `G:call-center`, `G:settings` |
| Retry settings | Settings → Configuration → Call Center Retry | Documented but not observed | `G:settings` |
| Agent's phone layout | – | Unknown | – |

## Orders

| Part | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Menu | Orders, replacements, rejected, held ("pending"), with couriers, cancel reasons, order tags | Verified | S:05 |
| List tools | Search, filter, columns, normal or grouped-by-date view, export, status sync, bulk upload | Verified | S:05 |
| Filters | 11, including status, last cancel reason, payment, employee, date, postponed date, shipment status, tags, courier account, unread notes | Verified | S:05, MO-06 |
| Order details | Items, customer, address, totals, saved delivery history | Documented but not observed | `G:orders` |
| Activity timeline | "Every status the order went through, when, and by whom". Each warehouse action also adds its status change | Documented but not observed | `G:orders`, `G:warehouse` |
| Do edits to price, address or notes appear in it? | – | Unknown | – |
| Notes | For the team only; customers never see them. A filter finds unread notes. The new-order form has separate staff and customer notes | Partially verified | `G:orders`, MO-06, MO-07 |
| Other actions | Duplicate order, tags, link customer, raise an issue, take back from employee, delete if early | Documented but not observed | `G:orders` |
| Bulk | Status sync up to 500, not Shopify; take back; tag | Documented but not observed | `G:orders` |

## Cancel reasons

| Part | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Own page under Orders | A list managed by the business | Verified (menu); contents Unknown | S:05 |
| Reason when cancelling | Required from a caller | Documented but not observed | `G:call-center` |
| Same reason elsewhere | The orders guide says the team "**can** record why" | Documented; see contradictions | `G:orders` |
| Custom reason | Staff may type one; it waits for review. The report counts pending ones and how fast they are reviewed | Partially verified | MO-20, `G:reports` |
| Second reason | If a customer picks another reason on an already cancelled order, **the first is kept** and the owner is told | Documented but not observed | `G:automations` |
| Report | Filters: period, product, store, courier account (archived included), city, before/after shipping. Cards include cancellations, unique cancelled orders, total, before and after rates | Verified (all zero) | S:23 |
| The ready-made reason texts | – | Unknown | – |

"Cancellations" and "unique cancelled orders" are separate cards, so one order can probably be cancelled more than once (**Inferred**).

## Stuck store orders

| Part | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Cards | Waiting, retrying, successful, failed | Verified | S:07 |
| Columns | Retry state, store, order state, customer, phone, email, products, outside order number, order problems, tries, actions | Verified | S:07 |
| Buttons | Recheck selected, retry selected, retry all eligible, delete selected, export | Verified, disabled when empty | S:07 |
| Repair | Link an SKU or create a product on that line; every line needs stock; then retry | Documented but not observed | `G:orders`, `G:integrations` |

## Warehouse

| Tab | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Distribution | Unassigned, assigned. Assign window: all, needs fix, ineligible | Partially verified | MO-11, `G:warehouse` |
| Print | Not printed, printed. Label from Madar or the courier; packing list with shelf places | Documented but not observed | `G:warehouse` |
| Prepare | Scanner, in preparation, prepared | Partially verified | MO-11 |
| Outgoing | Cards: ready, shipped today, total shipped, handover files. Subtabs: scan, files. Courier filter, sound switch, one column per courier. Accepts order code **or tracking number** | Verified, no scan made | S:12 |
| Returns | Return scan, return files | Partially verified | MO-11 |
| Operation log | Every action with employee, result, time, success rate; PDFs of right and wrong scans | Documented but not observed | `G:warehouse` |

## Accounts and collections

| Part | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Uncollected orders | Order, courier, shipping charged, due, uncollected, delivery date, state. Search by order, tracking, name, phone. Import, export | Verified, empty | S:14 |
| Six account tabs | Overview, expenses, supplier accounts, cash payments, month close, safes | Verified | MO-13 |
| Safes | Accounts, transactions, transfers | Partially verified | MO-13, `G:accounts` |
| A **courier payout** as its own record | Not found. Money is entered order by order, or from a file | Inferred from screens and guide | S:14, `G:accounts` |

## Automations and reports

| Module | Detail | Label | Evidence |
| --- | --- | --- | --- |
| Automations | Paths, builder, logs, running, upsells | Partially verified, no runs | MO-17, [automation model](MADAR_AUTOMATION_MODEL.md) |
| Reports | Orders, employees, WhatsApp, AI, courier by city, cancel reasons, and a collections report the guide does not count | Verified, empty | MO-19 to MO-24 |
| Employee report | Assigned, confirmed %, shipped %, delivered %, failed preparation | Verified, empty | MO-21 |
| Talk time, calls per hour, time to first call | Not found on screens or in guides read | Unknown | – |

## Other modules

| Module | Purpose | Label | More |
| --- | --- | --- | --- |
| Dashboard | 12 figures against the previous period | Verified | `G:dashboard`, MO-03 |
| Customers | Phones, addresses, tags, segments | Documented but not observed | `G:customers` |
| Products | Variants, bundles, nine stock figures, idle products | Verified | MO-09, `G:products` |
| Purchases | The way bought stock enters | Partially verified | `G:purchases` |
| Couriers, stores | Accounts, rules, sync history | Verified, none connected | `G:integrations`, MO-14 to 16 |
| Team | Employees, roles | Verified | [permission model](MADAR_PERMISSION_MODEL.md) |
| Issues | Board by who must act | Verified | RE:MADAR_WORKFLOW_CATALOG W11 |
| Settings | Order path, stock, retries, alerts | Company tab verified; the rest documented | `G:settings` |
| Inbox, campaigns, SMS, AI, plans, referrals | Not studied again | Earlier study only | MO-26 to MO-31 |
