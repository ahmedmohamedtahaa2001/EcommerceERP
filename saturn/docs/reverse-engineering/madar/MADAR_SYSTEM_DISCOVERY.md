# Madar: system discovery

2026-12-29. Agent 2 (Madar reverse engineering). Read-only study of `https://getmadar.net`, compared with SATURN code.

## Short answer

- Madar runs daily work as **a chain of scan-and-check steps with a named owner**: who calls, who packs, which parcel left in which signed file, what came back and in what condition, which cash box got the money.
- Its strongest ideas for SATURN: item condition and cause on returns, a signed handover file, a call queue with a retry plan, cancel reasons, and a preview before stock or money changes.
- **Do not copy its money model.** Madar calls an order "fully collected" when *cash received + courier fee* covers the amount due, and it has no separate settlement state. The owner's rule keeps delivery, customer collection and courier settlement apart.
- SATURN is stronger in Shopify sync, double-parcel protection, visible failures, profit quality, audit and manufacturing.
- Nothing in Madar was seen running with real data. Its behaviour below comes from screens and its own guides.

## The files

| File | For |
| --- | --- |
| [MADAR_MODULE_INVENTORY.md](MADAR_MODULE_INVENTORY.md) | What each module holds, and the SATURN equivalent |
| [MADAR_WORKFLOW_CATALOG.md](MADAR_WORKFLOW_CATALOG.md) | All 22 order statuses; every workflow, step by step |
| [MADAR_DOMAIN_MODEL.md](MADAR_DOMAIN_MODEL.md) | Records, links, rules that always hold |
| [MADAR_PERMISSION_MODEL.md](MADAR_PERMISSION_MODEL.md) | The 303 permissions in 54 groups, roles |
| [MADAR_DATA_FLOW_ANALYSIS.md](MADAR_DATA_FLOW_ANALYSIS.md) | How orders, stock and money move; failures |
| [MADAR_SATURN_GAP_ANALYSIS.md](MADAR_SATURN_GAP_ANALYSIS.md) | The matrix: adopt, adapt or reject |

## Labels

| Label | Meaning |
| --- | --- |
| **SCREEN** | Seen on a signed-in page. Proves the control exists, not that it works |
| **GUIDE** | Madar's own guide says so. Not seen working |
| **INFERRED** | My conclusion. Could be wrong |
| **UNKNOWN** | No evidence either way |

SATURN statements were read in code: `C/` = `saturn/apps/api/src/contexts/`, on `ERP-ops` at `478a7e0561` (the merged release branch) unless noted. Nothing was run. A teammate was editing that worktree at the same time, so check line numbers before use.

## Method and access

| Source | How | Coverage |
| --- | --- | --- |
| Public guides | Separate signed-out browser; every tab and question opened | 13 of 22 read in full: orders, warehouse, call centre, accounts, settings, team, purchases, issues, support tickets, how-to-use, integrations, products, automations. Reports guide: read, short |
| Signed-in pages | One extra tab in the owner's own Brave window, closed at the end. The owner's tabs were not touched | Orders, roles, employees, uncollected and collected orders, accounts, safes, supplier accounts, month close, returns, distribution, couriers, courier rules, sync history, purchases, suppliers, notifications, issues, settings (company tab) |
| Earlier study | Read in full and sampled, see below | [madar-competitive-analysis](../../research/madar-competitive-analysis/README.md) |

The earlier study was not committed when this was written. It sits in the main checkout, so its links work only after it is added to this branch. Its codes (`MO-`, `MD-`, `S-`) are repeated here where used.

**Not done:** nothing was saved, sent, toggled, imported or connected. No Madar API was called directly. Cookies, storage and passwords were not read. The new-role form was opened and left unsaved.

### What could not be reached

| Item | Why | Effect |
| --- | --- | --- |
| Any process with real data | The workspace has no orders, employees or connected courier | Error messages, speed and edge cases are UNKNOWN |
| Settings tabs other than Company | They did not switch while my tab stayed in the background; I did not take over the owner's window | Call retry, stock rule and alert settings are GUIDE only |
| Return files list, outgoing files, operation log | Same reason, or the address fell back to Distribution | Earlier screenshots (MO-11) plus GUIDE |
| Campaign wizard, connection forms | Skipped on purpose: they may save by themselves | UNKNOWN |
| Individual notifications | The list showed a count of 8 but no text | Types come from the guides |
| Guides not re-read | dashboard, customers, inbox, campaigns, SMS, AI, plans, referrals | Earlier study only (MD-13, 15 to 17, 19) |

## Checking the earlier study

| Earlier claim | Result now |
| --- | --- |
| 21 order statuses (MO-05) | **Corrected: 22**, on screen and in the guide |
| Three couriers (MO-15) | **Changed: four.** Line Express now has a card |
| 3 built-in roles (MO-25) | Holds. The page's own total cards show 0 above a table of 3 |
| Issue counters disagree with the board (MO-18) | Holds, and the first column moved from 193 to 195 during the day while the workspace still showed no issues. Cause UNKNOWN; **not probed** |
| Stock and variant sending to stores is off (MD-04) | Holds. The guide shows it as "coming soon" |
| Bulk status sync leaves out Shopify (MD-04) | Holds |
| Outgoing webhooks "soon" (MD-20) | **Contradictory guide:** one part describes full setup with signing and test, another still says "coming soon" |
| SATURN: no handover beyond a partial step (S-30) | **Corrected:** a handover box exists (`apps/web/src/pages/warehouse/WarehousePage.tsx:101`). It records a time only: no courier check, no file, no order status change (`C/inventory/warehouse/service.ts:365`) |
| SATURN: receiving changes neither stock nor cost (S-11) | **Corrected:** receiving a purchase line books the goods into quarantine through a second service (`C/inventory/purchase-orders/routes.ts:184`), and a scan then makes them sellable. Cost is still not updated. While goods wait, they **lower** sellable stock: see gap row 12 |
| SATURN: returns can finish without stock (S-05) | **Still true** on the release branch |

## Key findings

| # | Finding | Label | Business meaning | SATURN today | Advice | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| K1 | Returns record a condition, a restock quantity and who caused the damage for each item, then make a return file (`/en/documents/warehouse`) | GUIDE; page SCREEN | Stock is right and blame is recorded | One result for the whole return; "refurbish", "outlet" and "liquidate" add sellable stock (`C/fulfillment/returns/service.ts`, `applyDisposition`) | Adapt now, with the owner's four outcomes and split quantities | High |
| K2 | Outgoing parcels are scanned, grouped by courier, and turned into a file the courier signs. No file if stock is short or couriers are mixed | GUIDE | Proof when a parcel is lost | Time stamp only | Adapt next | High |
| K3 | Uncollected order → enter net cash, actual fee, cash box. "Fully collected" means net + fee covers the due | GUIDE; columns SCREEN | Easy, but hides whether the customer paid or the courier did | Payment per order from statement lines, with part payment (`C/finance/settlements/collections.ts`) | **Reject the merged state.** Take only the separate "net", "actual fee" and "over-collected" figures | High |
| K4 | Automations and call agents may not change an order once the warehouse or courier has it; the attempt is logged with a reason | GUIDE | Protects physical truth from automatic changes | A Shopify update can overwrite a newer status (finding F4 in `docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md`) | Adopt the rule now | High |
| K5 | Orders have one named caller; failed calls follow a day-by-day plan with a final status | GUIDE; tabs SCREEN (MO-04) | Fewer forgotten calls | Shared queue; messages repeat, then "needs agent" (`C/sales/confirmations/service.ts:178`) | Adapt; reuse the leads rotation | High |
| K6 | Any stock or money change through a purchase is previewed, reversible, and locked after month close | GUIDE | Old figures stop moving | No preview, no lock | Adapt later | Medium |
| K7 | 303 separate permissions, one for each warehouse tab, one for undoing a sync | SCREEN | Exact access, but hard to manage | 29 permissions, 11 fixed roles; the database already stores roles per business | Take the idea of a few sharper permissions, not the number | High |
| K8 | A courier timeout is left to a person: check with the courier before trying again | GUIDE | Risk of two parcels | Automatic 30-minute hold and reuse (`bosta/create-guard.ts`) | Keep SATURN's | High |

## Weak points in Madar worth avoiding

| Observation | Label |
| --- | --- |
| One guide says a warehouse rejection is final; another lets staff confirm the rejected order again | GUIDE, contradiction |
| "Collect in parts" is offered, yet the collect form must cover the whole open amount before its button works | GUIDE, contradiction; real behaviour UNKNOWN |
| The collect form starts with the courier fee equal to what the customer paid for shipping. If nobody edits it, the fee is a guess stored as fact | GUIDE; the risk is INFERRED |
| Deleting a store erases everything synced from it | GUIDE (MD-06) |
| Changes made while a sync direction is off are never caught up | GUIDE (MD-06) |
| A month can be closed once, with no reopening described. How a late return is handled is UNKNOWN | GUIDE |
| Permission names meant for Madar's own staff appear in a customer's role form, one of them as a raw code | SCREEN. Whether they do anything was **not** tested |

## Open questions

1. What is seen when a courier refuses a shipment, or a scan is repeated?
2. Can one item be split between "good" and "damaged" in the same return?
3. What happens when a delivered order in a closed month comes back?
4. Does undoing a sync really work on a connected store?

A demo by Madar, or a store connected for testing, would answer all four.
