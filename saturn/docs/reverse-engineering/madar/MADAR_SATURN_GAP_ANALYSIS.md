# Madar and SATURN: gap analysis

2026-12-29. Labels: [MADAR_SYSTEM_DISCOVERY.md](MADAR_SYSTEM_DISCOVERY.md). SATURN read on `ERP-ops` at `478a7e0561`; `C/` = `saturn/apps/api/src/contexts/`. Nothing was run on either side. `MO-`, `MD-` and `S-` codes come from the [earlier evidence ledger](../../research/madar-competitive-analysis/EVIDENCE_LEDGER.md); `S-` rows marked † were not checked again.

**Priority:** P0 money, stock integrity, security · P1 daily work or proof · P2 useful · P3 later. **Adopt** = same idea. **Adapt** = the idea, changed to fit SATURN. **Reject** = not for SATURN.

## Where the gaps are

- **This release:** returns (row 1), automatic changes over physical facts (row 2), and how waiting goods count (row 12).
- **Next:** call queue, handover proof, cancel reasons, staff view of stuck orders (rows 3 to 7).
- **Later:** courier payouts and cash, purchase cost, item-level sync history, custom roles.
- **Do not take:** Madar's merged "collected" state, its 22 statuses, default courier fees, deleting held orders.

## The matrix

| # | Capability | Madar evidence | SATURN current state | Gap | Priority | Proposed design |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Returned and refused goods | GUIDE `warehouse`: condition, restock quantity, cause, one door for both; page SCREEN | Whole-return result; the screen skips it; unsellable results add sellable stock; refused parcels have no route (`C/fulfillment/returns/service.ts:627`, `packages/domain/src/order-state-machine.ts:29`) | Owner's rule is not met | **P0** | **Adapt.** Lifecycle design section 8: outcome per item and quantity, one transaction. Add from Madar an optional `caused_by`. Why adapt: the owner's four outcomes and split are stricter than Madar |
| 2 | Automatic changes may not overwrite physical facts | GUIDE `automations`: nine protected statuses, checked when applied, refusal explained | Shopify pull can replace a newer status (`applyPull` in `C/integration/integrations/shopify/order-sync.ts`; lifecycle F4) | No check at the moment of writing; no explanation | P1, this release | **Adopt.** `expectedFrom` on `updateStatus`; one exception holding current status, wanted status and reason |
| 3 | Call queue | GUIDE `call-center`; tabs MO-04 | Shared list, message follow-ups, work locks (`C/sales/confirmations/service.ts`) | No owner, next time or daily plan | P1 | **Adapt.** Add assignee, next attempt and attempt count to `cod_tasks`; reuse the leads rotation. Start with take, assign, no answer with next time. Rules and transfers later |
| 4 | Handover proof | GUIDE `warehouse`: scan, one courier, signed file | A time on packed orders; screen exists (`C/inventory/warehouse/service.ts:365`, `WarehousePage.tsx:101`) | No courier check, sheet or signature; order does not move | P1 | **Adapt.** Handover record with parcels; refuse a wrong courier; print sheet; store signed photo. Evidence beside the status, no new status |
| 5 | Damage and loss claims | GUIDE: cause per item. No claim step found | Claims exist in the API (`/v1/claims`; lost, damaged, false delivered) with no screen | Nothing feeds claims | P2 | **Adapt.** Courier-caused damage or loss opens a claim draft. Goes further than Madar |
| 6 | Cancel reasons | SCREEN MO-20; permissions in four levels | No reason field in code; free note | Cannot be counted | P1 | **Adapt.** Under 12 reasons plus "other"; keep before and after shipping apart |
| 7 | Stuck store orders | SCREEN MO-08; GUIDE `orders` | Better automatic recovery; view needs settings permission (S-16†) | Staff cannot see or fix | P1 | **Adapt.** One read list for order staff, with reason and recheck. **Reject** deletion |
| 8 | Collection | SCREEN columns; GUIDE `accounts`: net + fee must cover the due | Part payments stay open (`C/finance/settlements/collections.ts`, migration `20261229000100`) | None in the state itself | P0 already done in code, not released | **Reject** the merged state and the default fee: they hide who owes what. **Take** three separate figures: reported net, actual fee, over-collected |
| 9 | Courier payout received | Mixed into collection | None: lines are what the courier reports | Money that reached us is not recorded | P2 | **Build SATURN's own.** Payout record (date, amount, account) matched to statements; show the difference |
| 10 | Days since delivery on unpaid orders | GUIDE: sort by delay | Unpaid orders are shown; age by delivery date not confirmed | Chasing is manual | P2 | **Adopt**, only for orders with a linked delivered shipment |
| 11 | Cash boxes and month close | SCREEN safes, month close | None (S-12†) | Two sets of books | P2 | **Adapt**, after rows 8 and 9. Lock back-dated changes, allow dated corrections. Avoid a close with no way back |
| 12 | Goods arriving | GUIDE `purchases`: stock rises on acceptance only | Quarantine, then a scan to a shelf. Waiting goods are **subtracted** from sellable; damaged ones for good (`C/inventory/receiving/service.ts:162`, `C/catalog/availability/service.ts:17`) | Sellable stock too low while goods wait. CONFIRMED by reading | **P1** | **Keep** SATURN's quarantine, which is safer. Fix the sum; details in the [data flow file](MADAR_DATA_FLOW_ANALYSIS.md) |
| 13 | Cost and supplier balance | GUIDE: weighted average, paid and owed, undo while open | Receiving does not change cost; no supplier payments (S-12†) | Old costs in profit | P2 | **Adapt.** Average with dated history. Decide first whether SATURN or Shopify owns cost |
| 14 | Preview before a large change | GUIDE: purchases, distribution, transfers, status sync | Some confirmations | Uneven | P2 | **Adopt** for stock, money and bulk actions: before, after, skipped and why |
| 15 | Courier choice | SCREEN: four couriers, named accounts | Bosta; others are placeholders (S-10†) | One courier | P2 | **Adapt.** Shipment keeps its account for life. One courier at a time, each with the duplicate guard |
| 16 | Courier rules with a test box | GUIDE `integrations`; SCREEN | Scoring helper in `C/sales/routing/service.ts` | Not useful with one courier | P3 | **Adapt** after row 15 |
| 17 | Double-parcel protection | GUIDE: a person checks after a timeout | Automatic hold and reuse (`bosta/create-guard.ts`) | **SATURN is stronger** | – | Keep; require it for every new courier |
| 18 | Fix the address before sending | GUIDE: needs-fix group | Errors come back per order | Extra round trip | P2 | **Adopt** for known Bosta fields |
| 19 | Order statuses | SCREEN: 22 and custom | 12, enforced | **SATURN is stronger** | – | **Reject.** Use tags and result fields |
| 20 | Tags, saved filters, filtered export | GUIDE | Export takes everything (`C/analytics/exports/service.ts:40`) | Staff filter in Excel | P2 | **Adopt** tags and "export what I see" |
| 21 | Order upload by file | GUIDE, MO-05 | None | Low need while Shopify is the source | P3 | **Reject** for now: orders outside Shopify would split the truth |
| 22 | Sync history by item | GUIDE `integrations`; page SCREEN, empty | Per step; failed edits with reasons | "What changed?" has no answer | P2 | **Adopt** the view |
| 23 | Undo a sync | GUIDE: by difference, only if unchanged | None | – | P3 | **Adapt** those rules through the edit queue; test store first |
| 24 | Two-way store sync | GUIDE: stock and variant sending off (MD-04) | Products, stock, orders, customers, costs | **SATURN is stronger** | – | Keep; prove it daily (R25) |
| 25 | Lost webhook | GUIDE: check the setup | Hourly sync and history import | **SATURN is stronger** | – | Keep |
| 26 | Issues board | SCREEN MO-18; GUIDE | Exceptions with due times, tickets, locks | No "waiting for whom" | P2 | **Adapt**: one field on exceptions. **Reject** a second board |
| 27 | Permissions | SCREEN: 303, custom roles | 29, 11 fixed roles, row security | Less exact, but simpler and deeper | P2 | **Adapt**: split only assign, hand over, cash. Custom roles by copying. See [permission model](MADAR_PERMISSION_MODEL.md) |
| 28 | Audit | Logs per area; none for everything found | One page, before and after (S-29†) | **SATURN is stronger** | – | Keep |
| 29 | Alerts | GUIDE: job result, tries used up, retry failed | Morning report has no sync line (S-15†) | Failures are found late | P1 | **Adopt**: one message per problem |
| 30 | Profit | MD-16: price minus cost | Actual and estimated fees, missing cost flagged; known errors in the finance review | **SATURN is stronger** once F5 to F9 there are fixed | – | Keep |
| 31 | Stock figures explained | SCREEN MO-09 | Four buckets | "With courier" missing | P2 | **Adapt**, from linked shipments only |
| 32 | Bundles | GUIDE: stored in the order as items | Table with no code (S-13†) | Missing | P3 | **Adopt** Madar's method if the shop sells sets |
| 33 | Receipt history by phone | GUIDE: Bosta history, saved as a snapshot | Own risk score (`C/sales/risk/service.ts`) | No outside signal | P2 | **Adapt** only if Bosta allows it; advise, never block |
| 34 | Automation builder | GUIDE `automations` | Recipes; a general engine that records "ok" and does nothing (`C/customers/crm/service.ts:465`) | False success | P1 for the false record | Hide the empty engine. **Reject** a builder now |
| 35 | Social inbox, campaigns, AI replies | MO-26, MO-27 | One-way messages | Large | P3 | **Reject** for this programme: another product |
| 36 | Manufacturing | Not found in its menu (MO-01) | Materials to floor | **SATURN is stronger** | – | Keep |

## Recommended for this release

Nothing here needs a parallel system or a new order status.

| Item | Row | Depends on |
| --- | --- | --- |
| Return inspection per item, with optional cause; refused parcels included if capacity allows | 1 | Lifecycle design, section 8; fix F3 there first |
| Protected statuses with an explained refusal | 2 | Lifecycle F4 |
| Release the part-payment work; keep "reported" wording | 8 | Release blockers in the finance review |
| Correct sellable stock while goods wait, **or** at least count the live effect first and decide | 12 | Read-only count by the Lead |
| Hide the empty automation engine | 34 | None |

## Tests to add

| # | Test |
| --- | --- |
| T1 | 10 on hand, receive 20: sellable stays 10; release 20: sellable is 30 |
| T2 | Receive 5 of which 2 are damaged: sellable never falls below what it was |
| T3 | Purchase receipt fails after the line is counted: neither is saved |
| T4 | Return of 3: 1 sellable, 1 damaged, 1 needs repair → on hand +1 only |
| T5 | Same inspection sent twice → one stock movement |
| T6 | Shopify "fulfilled" arrives after Bosta "delivered": order stays delivered, refusal recorded |
| T7 | Later, handover: a parcel of another courier is refused and nothing is saved |
| T8 | Later, calls: two agents press "take next" together → different orders |

## Differences from the earlier roadmap

| Item | Change |
| --- | --- |
| R1 | Must also cover refused parcels, split quantities, and results that wrongly add stock |
| R9 | Cheaper: rotation, reassignment and workload exist for leads |
| R13 | A handover screen exists; add proof to it |
| R16 | Receiving does book goods; the missing part is cost, plus the sellable-stock error above |
| R17 | Needs a courier payout record first (row 9) |
| R20 | Cheaper in the database, but the API's fixed role list must move too |

## Contradiction with the brief

None on facts. One addition: the brief lists return handling as the stock risk; receiving has a related one (row 12).

## Not checked

Live data; any running screen of SATURN; rows marked †; Madar with real orders. See [access limits](MADAR_SYSTEM_DISCOVERY.md#what-could-not-be-reached).
