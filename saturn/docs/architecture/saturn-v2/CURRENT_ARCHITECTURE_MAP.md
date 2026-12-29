# SATURN today: map for V2

2026-12-29, `c1ff82538f` (`feature/saturn-v2-operations`), 55 migrations. `C/` = `saturn/apps/api/src/contexts/`.

This file adds a verdict per module. For structure, read [DDD](../ddd.md), [architecture map](../SATURN_ARCHITECTURE_MAP.md), [data ownership](../SATURN_DATA_OWNERSHIP_MATRIX.md) and [database review](../DATABASE_ARCHITECTURE_REVIEW.md). In this set: [states](STATE_MACHINES.md), [events](EVENTS_AND_JOBS.md), [permissions](PERMISSION_MATRIX.md), [call queue](CALL_QUEUE_STARTING_POINT.md), [Madar comparison](../../product/saturn-v2/SATURN_VS_MADAR_CAPABILITY_MATRIX.md).

**How far this goes.** The order, confirmation, risk, leads, locks, returns, approvals and automation code was read closely. The rest was read in outline (services, routes, sizes, wiring) and is marked °. "Works" means the code path is complete, not that it was tested here: no test was run.

## 1. Modules

Size = lines. **Change** = what V2 should do with it.

### Sales

| Module | Size | State | Change |
| --- | --- | --- | --- |
| orders | 3,392 | Works. Moves are checked at the moment of writing | Extend: cancel reason, closing call tasks. **Keep** the state table. Migration for the reason |
| confirmations | 547 | Works as a shared list; answer and order can disagree | **Refactor first**, then build the queue. Migration |
| risk | 580 | Score works; the gate says "hold" without holding. `CodService` lives here though it is about confirmations | Move `CodService` next to confirmations when touching it |
| quotes ° | 587 | Works; the only user of approvals | Keep |
| cart-recovery ° | 651 | Works, with n8n | Keep |
| channels ° | 337 | Works | Keep |
| routing ° | 197 | Preview only | Leave until there are several couriers or warehouses |

### Customers and support

| Module | Size | State | Change |
| --- | --- | --- | --- |
| leads | 722 | Works. **Best pattern to reuse** (turns, taking back, load) | Reuse the pattern, not the function |
| customers ° | 967 | Works | Keep |
| customer-insights ° | 371 | Works | Keep |
| crm | 845 | Mixed: consent, automations, alerts. The automation part does nothing | Split; remove or hide the engine |
| segments | 1 | **Empty** | Delete or build |
| inbox | 780 | Tickets work; "send to customer" does not send | **Fix the false send** |
| support ° | 292 | Works; tickets live in two modules (`support`, `inbox`) with two sets of routes | Merge later |
| tickets | 1 | **Empty** | Delete |
| work-locks | 352 | Works | Reuse; list new routes in `guard.ts` |

### Inventory and fulfilment

| Module | Size | State | Change |
| --- | --- | --- | --- |
| stock | 1,867 | Works; one ledger. **Core** | Do not go around it |
| receiving | 812 | Works, but goods waiting are **subtracted** from sellable stock (`receiving/service.ts:162` with `catalog/availability/service.ts:17`) | Decide the meaning, then fix |
| warehouse | 740 | Pick, pack by scan with photo, handover time | Extend: handover record. Migration |
| inventory °, putaway °, purchase-orders ° | 1,569 | Work | Keep |
| suppliers | 743 | Orders and suppliers; no payments or balance | Extend later. Migration |
| reorder | 1 | **Empty**; suggestions live in `suppliers` | Delete |
| returns | 1,354 | Works: result per unit, refused parcels, two-person refunds. `exchange-service.ts` is a leftover | Keep; fix or remove `/v1/exchanges` |
| shipments ° | 993 | Works, with link checks | Keep |
| fulfillment °, delivery-analytics ° | 801 | Work | Keep |
| tracking ° | 51 | Thin | Keep |

### Finance

| Module | Size | State | Change |
| --- | --- | --- | --- |
| finance ° | 1,067 | Works; see [finance review](../FINANCE_AND_SETTLEMENT_REVIEW.md) | Keep the meanings |
| settlements ° | 1,123 | Works; statement import is blocked on purpose (`20261230000200`) | Do not unblock here |
| payments | 46 | Meaning is in **database triggers** | Do not set COD status in code |
| cod | 85 | Routes only; can resolve a task without moving the order | Retire after the queue is built |
| reconciliation | 214 | `ReconciliationService` is a stub that returns "imported", and is never created. `ReconcilerService` is another class | Delete the stub |
| accounting | 1 | **Empty** | Delete or build |

### Automation

| Module | Size | State | Change |
| --- | --- | --- | --- |
| recipes | 292 | **Works.** The real automation today | Build on it |
| automations | 377 | Starter list, plus the engine that does nothing | Hide |
| approvals | 191 | Works for quote discounts only | Reusable: register a handler per kind |
| notifications | 306 | Works; reports "sent" when the messenger only simulated | Pass the real channel through |
| playbooks ° | 343 | Works | Keep |

### Integration, analytics, manufacturing, platform

| Module | Size | State | Change |
| --- | --- | --- | --- |
| Shopify and Bosta (`integrations`) ° | 12,026 | Works; most sensitive code | **Must not change** for V2 features, except through the edit queue |
| sync °, webhook-inbox, connections, health ° | 4,608 | Work, durable | Reuse the inbox for WhatsApp replies |
| webhooks (outbound) | 463 | Subscriptions are saved; **nothing is ever sent** | Hide or finish |
| dashboard, digest °, kpis °, report-library °, reports °, scorecards °, exports ° | 2,649 | Work. Dashboard "to confirm" counts orders, not tasks | Point it at the queue |
| manufacturing (7 modules) ° | 7,163 | Works, own area | Leave alone |
| dlq | 315 | Replay does nothing and reports success | Hide |
| auth, users, api-keys, audit, settings, company, others ° | 5,048 | Work | Keep |

## 2. Code that reports success without doing the work

All **confirmed by reading**; none was run.

| # | Where | What it says | What happens | Can a user meet it? |
| --- | --- | --- | --- | --- |
| 1 | `C/customers/crm/service.ts:462` `runAutomations` | Run "ok", counted as ran | Inserts a row; the actions are never executed | API `POST /v1/automations/run`; no web caller found |
| 2 | `C/support/inbox/service.ts:248` reply to customer | Request succeeds | Saved as outgoing and counted as the first response; **never sent** (no `send` in `wiring.ts:417`). The API returns `sent: false` and `SupportPage.tsx:178` ignores it | **Yes, the Support page** |
| 3 | `C/sales/confirmations/service.ts:284` answer | Task answered | If the order move then fails, the order is unchanged and a retry is refused | **Yes, the Confirmations page** |
| 4 | `C/finance/cod/routes.ts` attempt | "confirmed" | Order does not move | API only |
| 5 | `C/platform/dlq/service.ts:135` replay | "replayed", ok | No handler (`wiring.ts:388`) | API only |
| 6 | `C/integration/webhooks/outbound-service.ts:127` | Subscription saved | `enqueue` is never called | API; no web caller checked |
| 7 | `apps/api/src/infrastructure/events/worker.ts:27` | Event queued | The worker is never started | Hidden |
| 8 | `C/sales/risk/gate-service.ts:63` | "hold", "auto_dispatch" | Adds a problem each time; order not held; nothing dispatched | API only |
| 9 | `C/fulfillment/returns/exchange-service.ts:117` | 201, with credited and charged amounts | Writes a return line only if a return is open; else just a note. No refund, reservation or shipment; replacement priced at **cost** | API `POST /v1/exchanges` |
| 10 | `C/automation/notifications/service.ts:180` | `sent: true` | Also when the messenger only simulated | Indirectly |
| 11 | `C/customers/crm/service.ts:520` alerts | Alert raised | A row only; no delivery is connected (`wiring.ts:419`) | Yes, as an alert row |
| 12 | `C/finance/reconciliation/service.ts` `ReconciliationService` | "imported: true" | Stub | No: never created |
| 13 | `C/customers/leads/service.ts:254` | Lead moved | Counted even if the update changed nothing | Counts only |

**Honest ones, for contrast:** the messenger says `simulated` and the Confirmations page shows it; recipes store `simulated`, `skipped`, `failed`; the Shopify queue ends unsent edits as `skipped`.

Fix 2 and 3 first: people see them every day.

## 3. Tight coupling

| Link | Why it matters |
| --- | --- |
| Validation → confirmation by a late-bound callback (`wiring.ts:275-284`) | Runs after the order is saved; a failure shows an error for an order that was validated |
| Status → Shopify by a trigger on `actor_type` | Who is written on the event decides whether the shop hears |
| Status and stock in separate transactions (`lifecycle-service.ts:106-116`) | A failure between leaves stock held or not taken off |
| `cod_tasks` feeds the risk score (`risk/service.ts:342`) | New uses of `needs_agent` change scores |
| Locks listed by route in `guard.ts` | A new route is unprotected by default |
| Row security in groups of keys | Fine separation needs policy changes, not only guards |

## 4. Reuse

Work locks · leads rotation pattern · approvals with a handler · recipes · `updateStatus` with an expected status · create guard with "unknown" (for any outside call) · webhook inbox · advisory job lock · `app_member_name` · four-eyes refunds · scan matching in packing.

## 5. Must not change

Order state table · Shopify write guard and edit queue · Bosta create guard · COD payment triggers · stock ledger as the only way to change stock · block on statement import · factory tables · applied migrations · the 71 historical orders.

## 6. Needs a migration

Call queue (owner time, next call, one open task per order) · cancel reason · handover record · "waiting for whom" on exceptions · new permissions · supplier balance, courier payouts, cash boxes (later). Existing live rows must fit first; see [migration audit](../../releases/MIGRATION_AUDIT.md).
