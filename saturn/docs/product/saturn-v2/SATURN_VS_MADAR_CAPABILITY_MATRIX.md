# SATURN and Madar: capability matrix for V2

2026-12-29. SATURN side checked in code at `c1ff82538f`; nothing was run. Call-queue work begun since then is not counted. Madar side **not looked at again**: taken from the [gap analysis](../../reverse-engineering/madar/MADAR_SATURN_GAP_ANALYSIS.md), [workflows](../../reverse-engineering/madar/MADAR_WORKFLOW_CATALOG.md), [modules](../../reverse-engineering/madar/MADAR_MODULE_INVENTORY.md) and [permissions](../../reverse-engineering/madar/MADAR_PERMISSION_MODEL.md).

**Madar evidence:** GUIDE = its written guides · SCREEN = seen on an (empty) screen · INFERRED · `MO-`, `MD-` = earlier ledger, which is **not in this worktree**. No Madar workflow was seen with real orders.
**Decision:** Exists · Improve · Adopt (same idea) · Adapt (changed to fit) · Reject · Defer.
**Priority:** P0 money, stock, security · P1 daily work or proof · P2 useful · P3 later.
`C/` = `saturn/apps/api/src/contexts/`. † = SATURN side taken from the gap analysis, not checked again.

## Build order

1. **Call queue with cancel reasons** (first build): [starting point](../../architecture/saturn-v2/CALL_QUEUE_STARTING_POINT.md)
2. Honest results: support replies, empty automation engine
3. Handover proof, and sellable stock while goods wait
4. "Waiting for whom" on problems, filtered export, preview before bulk changes
5. Courier payouts, then cash boxes and supplier balances

## Commerce core

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Order statuses | 22 plus custom (SCREEN, GUIDE) | 12, enforced (`packages/domain/src/order-state-machine.ts:47`) | **Reject** | Call and packing results belong in their own records | – | – |
| Automatic changes cannot overwrite facts | Nine protected statuses (GUIDE) | Expected status checked on write (`C/sales/orders/pg-store.ts:689`, `shopify/order-sync.ts:218`) | **Exists** | Built since the gap analysis | – | – |
| Two-way store sync | Stock and variant sending off (MD-04) | Products, stock, orders, customers, costs | **Exists** | SATURN is stronger | – | – |
| Lost webhooks | Check the setup (GUIDE) | Durable inbox and hourly sync | **Exists** | Stronger | – | – |
| Cancel reasons | List, before and after shipping apart (SCREEN MO-20) | Free note only (`C/sales/orders/routes.ts:38`) | **Adapt** | Under 12 codes plus "other"; every cancel path sets one | P1 | Migration |
| Tags, saved filters | GUIDE | No order tags found in `C/sales/orders` | **Adopt** tags | Replaces the wish for more statuses | P2 | – |
| Upload orders by file | GUIDE, MO-05 | None † | **Reject** | Shopify is the source | P3 | – |
| Bundles | Stored in the order as items (GUIDE) | Table `bundle_components`, no code | **Defer** | Only if sets are sold | P3 | – |
| Stuck store orders | List with reasons (SCREEN MO-08) | Failed imports retry; the view needs settings rights † | **Adapt**; **Reject** deleting | Order staff need to see them | P1 | – |

## Call centre

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Order has an owner | One active assignment (GUIDE) | `cod_tasks.assigned_to` exists, unused | **Adapt** | First build | P1 | Answer saved in one transaction |
| Take next, assign | By hand, evenly (GUIDE; MO-04) | None. Leads has turns (`C/customers/leads/service.ts:122`) | **Adapt** | Copy the leads pattern | P1 | Assign permission |
| Rules by product, city, value | GUIDE | None | **Defer** | No proven need with a small team | P3 | Above |
| Next call and daily plan | Tries and gaps per day; status when used up (GUIDE) | Three messages, 4 h apart (`C/sales/confirmations/service.ts:181`) | **Adapt**, simpler: next time and a limit | Day-by-day plans can wait | P1 | Follow-ups aware of owner and order |
| Attempt history | Tries used, next time (GUIDE) | Saved without the caller; never shown (`C/sales/risk/service.ts:222`) | **Improve** | Needed for fairness | P1 | – |
| Transfers | Now or scheduled (GUIDE) | Leads only (`leads/service.ts:346`) | **Adapt** the immediate one | – | P2 | Owner |
| Shifts | Does not know leave (GUIDE) | Off-shift list for leads | **Adapt** | Small gain over Madar | P2 | Managers may not edit settings today |
| Two people on one order | Owner only | Work lock with take-over (`C/support/work-locks`) | **Exists** | Keep beside ownership | – | – |
| Customer confirms on WhatsApp | GUIDE | Buttons and text replies | **Improve** | Wrong order possible; not durable; Shopify not told of a cancel | P1 | Inbox |

## Warehouse and stock

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Pack by scan | First and last scan move the order (GUIDE) | Scan match and photo (`C/inventory/warehouse/service.ts:288`) | **Exists** | Stronger proof | – | – |
| Handover to courier | Scan, one courier, signed file (GUIDE) | A time only (`warehouse/service.ts:365`) | **Adapt** | Record with parcels, sheet, signed photo; no new status | P1 | Migration |
| Goods arriving | Stock rises on acceptance (GUIDE) | Quarantine, but waiting goods lower sellable stock (`receiving/service.ts:162`, `availability/service.ts:17`) | **Improve** | Keep quarantine, fix the sum | P1 | One meaning for the bucket (factory uses it) |
| "With the courier" figure | SCREEN MO-09 | Not one of the stock figures † | **Adapt** | From linked shipments only | P2 | – |
| Counts, transfers, bins, ledger | Partly (GUIDE) | Yes | **Exists** | – | – | – |
| Manufacturing | Not in its menu (MO-01) | Materials to shop floor | **Exists** | – | – | – |

## Shipping and returns

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| No second parcel | A person checks after a timeout (GUIDE) | Create guard (`bosta/create-guard.ts`) | **Exists** | Stronger; required for any new courier | – | – |
| Return inspected per unit | Condition, quantity, cause (GUIDE) | Four outcomes per unit (`C/fulfillment/returns/service.ts:671`) | **Exists** | Built since the gap analysis | – | – |
| Refused parcels | Same door as returns (GUIDE) | `receiveRefused` (`returns/service.ts:767`) | **Exists** | Built since | – | – |
| Cause of damage | "Caused by" (GUIDE) | Not stored | **Adapt** | Feeds claims | P2 | – |
| Damage claims | No claim step found (GUIDE) | API `/v1/claims`, no web caller | **Adapt** | Draft from an inspection | P2 | Cause |
| Several couriers | Four (SCREEN) | Bosta only; others have placeholder addresses | **Defer** | One at a time, each with the guard | P2 | A real contract |
| Courier rules | GUIDE, SCREEN | Preview (`C/sales/routing/service.ts:100`) | **Defer** | Pointless with one courier | P3 | Above |
| Fix address before sending | GUIDE | Errors come back per order † | **Adopt** | Saves a round trip | P2 | – |
| Unlinked parcels | Not found | Matching screen (`bosta/routes.ts:251`) | **Exists** | – | – | – |

## Finance

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Part payment | Net plus fee must cover the due (GUIDE) | Own state, set by the database (`20261229000100`) | **Exists**; **Reject** Madar's rule | Madar hides who owes what | – | – |
| Default courier fee | Yes (GUIDE) | Actual and estimated kept apart | **Reject** | Guesses in the books | – | – |
| Courier payout received | Part of collection (GUIDE) | None † | **Adapt** | Date, amount, account, matched to statements | P2 | Statement import, blocked now |
| Days since delivery, unpaid | GUIDE | Not confirmed † | **Adopt** | Only for linked delivered parcels | P2 | – |
| Cash boxes, month close | SCREEN | None † | **Adapt** | Lock past dates, allow dated corrections | P2 | Payouts |
| Profit per order | Price minus cost (MD-16) | Actual and estimated fees, missing cost flagged | **Exists** | – | – | – |

## Purchasing

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Purchase orders | Yes (GUIDE) | 14 states and approval limit (`C/inventory/suppliers/service.ts:42`) | **Exists** | More steps than a small shop needs | – | – |
| Average cost | GUIDE | Receiving does not change cost | **Adapt** | With dated history | P2 | Decide who owns cost: SATURN or Shopify |
| Supplier balance, payments | GUIDE | None † | **Adapt** | – | P2 | Cash |

## Automation

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Rule builder | GUIDE | A generic engine that logs "ok" and does nothing (`C/customers/crm/service.ts:462`) | **Reject** builder; hide engine | A false record is worse than none | P1 | – |
| Ready-made automations | GUIDE | Recipes, with honest results | **Exists**; improve | No retry; can repeat after a crash | P2 | – |
| One alert per failure | GUIDE | Dashboard shows a sync problem (`C/analytics/dashboard/service.ts:150`); no line in the morning report | **Adopt** | Failures found late | P1 | – |
| Events to other systems | API and keys (GUIDE) | Webhook subscriptions that never send | **Improve** or hide | – | P2 | Outbox worker |
| Social inbox, campaigns, AI replies | MO-26, MO-27 | One-way messages. Support reply is not sent (`C/support/inbox/service.ts:248`) | **Reject** the inbox; **fix** the reply | Staff think customers were answered | P1 for the fix | Messenger wiring |

## Reports

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Agent results | GUIDE | Who confirms and what is delivered (`confirmations/service.ts:339`) | **Improve** | Add calls and reach rate. Agents' own view hides coworkers' names | P1 | Caller on attempts |
| Export what I see | GUIDE | Exports all (`C/analytics/exports/service.ts:40`) | **Adopt** | Staff filter in Excel | P2 | – |
| Sync history per item | GUIDE | Per step, and failed edits † | **Adopt** the view | "What changed?" | P2 | – |

## Administration

| Capability | Madar | SATURN now | Decision | Why | P | Depends on |
| --- | --- | --- | --- | --- | --- | --- |
| Permissions | 303 in 54 groups, custom roles (SCREEN) | 44 database keys, 11 roles, row security | **Adapt**: split assign, cancel, hand over, cash | `orders:cancel` is not enforced today | P1 | [Matrix](../../architecture/saturn-v2/PERMISSION_MATRIX.md) |
| Hide customer phones | Not compared | Key exists, never checked | **Improve** | Viewer and finance see phones | P1 | Owner's decision |
| Issues board | SCREEN MO-18 | Problems, tickets, locks | **Adapt**: "waiting for whom" | No second board | P2 | – |
| Audit | Logs per area (SCREEN) | One log, before and after | **Exists** | – | – | – |
| Preview before bulk | GUIDE | Uneven † | **Adopt** | Before, after, skipped and why | P2 | – |
| Undo a sync | GUIDE | None † | **Defer** | Through the edit queue; test store first | P3 | – |

## Changed since the gap analysis

| Row there | Now |
| --- | --- |
| 1, returns (P0) | **Built** in this branch |
| 2, protected facts | **Built** |
| 8, collection | Built, and now in this branch |
| 27, "29 permissions" | That is the API's list; the database has 44 keys |

"Built" means present in this branch. Nothing here says it is live.
