# Madar: domain model

Only what screens and guides show. Madar's database and code are UNKNOWN; the records below are **business concepts, not tables**. Labels: [MADAR_SYSTEM_DISCOVERY.md](MADAR_SYSTEM_DISCOVERY.md).

## Records and links

```mermaid
erDiagram
  STORE ||--o{ ORDER : sends
  STORE ||--o{ HELD_ORDER : "could not import"
  HELD_ORDER |o--o| ORDER : becomes
  CUSTOMER |o--o{ ORDER : "linked by phone or hand"
  ORDER ||--|{ ORDER_ITEM : has
  PRODUCT ||--|{ SKU : has
  SKU ||--o{ ORDER_ITEM : sold
  ORDER ||--o{ ASSIGNMENT : "one active"
  EMPLOYEE ||--o{ ASSIGNMENT : works
  ORDER ||--o{ SHIPMENT : "one active"
  COURIER_ACCOUNT ||--o{ SHIPMENT : carries
  HANDOVER_FILE ||--|{ SHIPMENT : lists
  RETURN_FILE ||--|{ RETURN_ITEM : lists
  ORDER_ITEM ||--o{ RETURN_ITEM : "condition, restock qty, cause"
  ORDER ||--o{ COLLECTION : "net + fee"
  COLLECTION }o--|| CASH_BOX : into
  PURCHASE }o--o| SUPPLIER : from
  PURCHASE }o--o| CASH_BOX : "paid from"
  CASH_BOX ||--|{ MOVEMENT : records
  PERIOD ||--o{ ORDER : locks
```

Most links are stated in the guides. The exact counts ("one active", "many") for assignments and shipments are stated; the rest are INFERRED.

## Records

| Record | Key facts | Evidence | SATURN | Difference |
| --- | --- | --- | --- | --- |
| Order | One status out of 22, plus own statuses, tags, notes, source store | SCREEN `/ar/orders` | `orders`, 12 statuses | SATURN is stricter; no tags |
| Held order | Reason, tries, state | SCREEN MO-08 | `webhook_inbox`, `shopify_order_imports` | Same purpose; not shown to staff |
| Assignment | One active per order; states: free, active, waiting for next try, finished, expired, taken back, moved | GUIDE `call-center` | `cod_tasks`, no owner | Missing owner and next time |
| Shipment | Belongs to a named account for life, even if the default changes later | GUIDE `integrations` | `shipments` | SATURN has one Bosta connection per business |
| Handover file | One courier; prints counted | GUIDE `warehouse` | `pack_records.handed_over_at` | Only a time |
| Return item | Condition, restock quantity, cause | GUIDE `warehouse` | `return_lines` with one result for the return | Missing |
| Collection | Net, actual fee, box, method, date; several per order | SCREEN collections | `settlement_lines` → `payments.collected_minor` | Different meaning, see below |
| Cash box | Cash, bank, wallet, or an employee's custody | SCREEN `/accounts?tab=safes` | None | Missing |
| Movement | Balance before and after; completed, waiting, reversed | GUIDE `accounts` | None | Missing |
| Purchase | Draft, pending, accepted, rejected, closed | GUIDE `purchases` | `purchase_orders`, `po_lines`, `receipts` | SATURN separates ordering from arrival, which is more exact |
| Period | A closed month; supplier periods close apart | SCREEN `?tab=monthClosing` | None | Missing |
| Issue | Type, priority, who must act, target time | SCREEN `/issues` | `exceptions`, `tickets` | No "waiting for whom" |
| Sync item | Before, after, tries, reason | GUIDE `integrations` | `sync_runs` per step | No item level |

## Rules Madar always holds

All GUIDE.

| # | Rule | SATURN |
| --- | --- | --- |
| R-1 | One active caller per order | Work lock while someone is on it, not an owner |
| R-2 | One active shipment per order | Yes, and it also survives a timeout (`bosta/create-guard.ts`) |
| R-3 | One courier per handover or return file | No file |
| R-4 | No stock, no handover | Stock is checked when an order is reserved |
| R-5 | Stock enters only through an accepted purchase or a restocked return | SATURN also allows adjustments and Shopify stock; needed for a two-way store |
| R-6 | A cash box never goes below zero | No box |
| R-7 | Money is reversed, never erased | Statement lines are kept; collected amount is recomputed from them |
| R-8 | A closed period does not change | No closing |
| R-9 | Physical statuses cannot be changed by automations | **Not held for Shopify updates** (F4, `docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md`) |
| R-10 | A deleted product is switched off, not erased | Archive |

## Where the two models really differ

| Subject | Madar | Owner's rule, SATURN | Judgement |
| --- | --- | --- | --- |
| Delivered | A status set by the courier | Same, from a linked shipment | Same idea |
| Customer paid the courier | Not separate | Separate fact | SATURN's is right |
| Courier's statement | Rows are entered as collected cash | Cash the courier **reports** | SATURN's is right |
| Courier paid us | The collection enters a cash box in the same step | Separate, not built yet | Build in SATURN as its own record |
| Returned item | Condition decides; count to restock is free | Received → inspected → decided; split; only sellable restocks | SATURN's rule is more exact; code does not follow it yet |

**Confidence:** high for concepts and rules, low for anything about storage.
