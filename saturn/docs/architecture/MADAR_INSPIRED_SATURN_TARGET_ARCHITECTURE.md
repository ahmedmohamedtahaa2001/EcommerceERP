# SATURN target architecture, with lessons from Madar

2026-12-29. Evidence: [Madar gap analysis](../reverse-engineering/madar/MADAR_SATURN_GAP_ANALYSIS.md) (36 capabilities), [lifecycle](ORDER_FULFILLMENT_LIFECYCLE.md), [Bosta](../integrations/BOSTA_SYNC_ARCHITECTURE.md), [finance](FINANCE_AND_SETTLEMENT_REVIEW.md), [database](DATABASE_ARCHITECTURE_REVIEW.md), [permissions](../security/RBAC_ARCHITECTURE_REVIEW.md), [screens](../product/UX_AND_MODULE_GAP_ANALYSIS.md). The Madar workspace was empty: its behaviour with real volume is UNKNOWN.

## The idea

**Four facts, kept apart.** Each has its own evidence, and none is guessed from another.

| Fact | Evidence | Where |
| --- | --- | --- |
| What the store says | Shopify fulfilment | `shopify_order_imports` |
| Where the parcel is | A linked shipment | `shipments` |
| What cash the courier reports | Statement lines | `payments.collected_minor` |
| What came back and in what state | An inspection | `return_inspections` |

When two facts disagree, a problem opens for a person. The system never picks the convenient answer.

## Capability matrix

| Capability | Madar evidence | SATURN before | Gap | Priority | Design | State |
| --- | --- | --- | --- | --- | --- | --- |
| A. Shipment proof | Separate shipping states (guide) | Shopify "fulfilled" = with courier | Cash and custody invented | P0 | Linked shipment required | **Built** |
| B. Automatic changes can't overwrite facts | Nine protected statuses (guide) | Last writer wins | Newer status lost | P1 | Expected status checked on write | **Built** |
| C. Honest courier sync | Recheck and retry (screen) | Repeated page = complete | Missing history hidden | P0 | Five sync states | **Built** |
| D. Trouble has a named place | Stuck-order list (screen) | Hidden or empty | Nobody looks | P1 | Matching tab, problems, dashboard row | **Built** |
| E. Courier cash | Net + fee must cover the due (guide) | Part = full | Debt hidden | P0 | Own model, lines that add up | **Built** |
| F. Returns by unit | Condition, quantity, cause (guide) | One answer per parcel | Wrong stock | P0 | Outcome per unit | **Built** |
| G. Call queue | Owner, next call (guide) | Shared list | No owner | P1 | Extend `cod_tasks` | Next |
| H. Handover proof | Scan and signed sheet (guide) | A time only | No proof | P1 | Handover record | Next |
| I. Cancel reasons | Listed reasons (screen) | Free text | Can't count | P1 | Short list | Next |
| J. Courier payouts, cash boxes | Safes, month close (screen) | None | Money received not recorded | P2 | Payout record matched to statements | Later |
| K. Custom roles | 303 permissions (screen) | Fixed roles | Small teams fit | P2 | Three extra rights, not 303 | Later |

## Built capabilities in detail

Points: 1 problem · 2 SATURN before · 3 Madar · 4 why better · 5 adopt, adapt or reject · 6 why · 7 modules · 8 database · 9 API · 10 screens · 11 permissions · 12 tests.

**A. Shipment proof.** 1 Orders looked shipped with no parcel. 2 Status alone decided. 3 Shipping has its own states. 4 Cash is owed only for parcels that exist. 5 Adapt. 6 Shopify stays the source for orders, the courier for parcels. 7 `sales/orders/custody-sql.ts`, `fulfillment/shipments/link-check.ts`. 8 `shipments.link_method`, one open review per order and reason. 9 `GET /v1/shipping/unmatched-orders`, `GET /v1/orders/:id/bosta-check` (saves nothing). 10 Matching tab, order page. 11 Read orders to look, write orders to link. 12 `bosta.integration`, `operations-integrity-routes`.

**B. Protected changes.** 1 A late Shopify answer replaced a newer status. 2 No check. 3 Refuses and explains. 4 Checked at the moment of writing. 5 Adopt. 6 Small and general. 7 `orders/pg-store.ts`, `lifecycle-service.ts`, `shopify/order-sync.ts`. 8 none. 9 409 when the order moved. 10 The normal message. 11 unchanged. 12 `shopify-two-way`, `shopify-order-status-flag`.

**C. Honest sync.** 1 "Complete" was false. 2 Yes or no. 3 Shows items to retry. 4 States: not started, running, partial, complete, failed. 5 Adapt. 6 Bosta documents no paging, so a repeated page means "stopped". 7 `integrations/bosta/service.ts`, `match.ts`. 8 `history_status`, `checked_at`. 9 Sync summary. 10 Integration Health, Bosta card. 11 unchanged. 12 `bosta-match`, `bosta.integration`.

**D. A place for trouble.** 1 Staff could not see stuck orders. 2 Settings screens only. 3 One list. 4 Counted, linked, and the answer is recorded. 5 Adapt; **reject** deleting stuck orders. 6 History must stay. 7 `orders/exception-service.ts`. 8 `exceptions.outcome`, `resolved_by`, `resolved_at`. 9 `outcome` on resolve. 10 Problems, dashboard. 11 Orders and shipments write, signed-in person. 12 `operations-integrity-routes`.

**E. Courier cash.** 1 Part payment closed the debt. 2 One flag. 3 Net + fee ≥ due means collected, with a guessed fee. 4 Reported cash, fee and remainder stay visible. 5 **Reject** Madar's rule. 6 It hides who owes what. 7 `payments/collection-sql.ts`, `finance/service.ts`. 8 `payments.collected_minor`. 9 `cash-position` has two "not confirmed" lines. 10 Money. 11 Read finance; the dashboard hides amounts from others. 12 `cod-partial-*`, `finance.integration`.

**F. Returns.** 1 Damaged goods became sellable. 2 One answer. 3 Per-item condition. 4 Quantities must add up; repair is decided later. 5 Adapt. 6 The owner's four outcomes are stricter. 7 `fulfillment/returns`. 8 `return_inspections`, `returns.kind`. 9 `POST /v1/returns/:id/inspection`, `POST /v1/returns/refused`; `/disposition` removed. 10 Returns page dialog, order page button. 11 Stock write, only in the person's own locations. 12 `return-inspection`, `operations-integrity-routes`.

## The 71 orders: how they will be settled

1. After release, "Marked shipped, not confirmed" shows them. Nothing is changed by the release or the sync.
2. A person opens the Matching tab, checks each number at Bosta, and sees the answer.
3. **Link** when it is the right parcel: the order takes the courier's result and its cash moves to the right line.
4. **Record what happened** when it can't be linked: delivered, returned, cancelled, still with the courier, not found, another courier, cash unknown, other. This records only.
5. Start with one or two orders and check them before going on.

Before step 3: je-x must not be in `SHOPIFY_WRITE_SHOPS`, and no automation may message customers on "delivered".

## Known and not solved here

| Item | Priority | Why it waits |
| --- | --- | --- |
| Goods waiting in quarantine are subtracted from sellable stock (`receiving/service.ts:162`) | P1 | The factory uses the same bucket with another meaning; choose one meaning first |
| Receiving a purchase saves the count and the stock separately | P2 | Same change |
| After an unclear Bosta create, a second parcel can be sent after 30 minutes | P1 | Look it up by reference before sending again |
| Shopify refunds may be subtracted twice in order profit | P1 | Check Shopify's behaviour first |
| Only the first Shopify tracking number of an order is kept | P2 | Needs a table |
| Missing foreign keys | P2 | Check live data for orphans first |
