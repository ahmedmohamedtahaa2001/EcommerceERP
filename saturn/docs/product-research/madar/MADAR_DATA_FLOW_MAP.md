# Madar: data flow map

Labels: [overview](MADAR_SYSTEM_OVERVIEW.md). **Documented but not observed** unless noted. Failure handling and the comparison with SATURN are in the [first study](../../reverse-engineering/madar/MADAR_DATA_FLOW_ANALYSIS.md).

## From order to call to cash

```mermaid
flowchart TD
  W[Store order arrives] --> I{Import works?}
  I -- no --> H[Held with reason] --> F[Staff fix and retry] --> I
  I -- yes --> N[New]
  N --> M{Assignment switch}
  M -- off --> P[Waits for a person to share it]
  M -- delay --> D[Wait] --> R
  M -- now --> R{A rule matches and has active people?}
  R -- no --> P
  R -- set time --> S[Collected until the time] --> A
  R -- yes --> A[With one employee]
  P --> A
  A --> C{Result}
  C -- retry status --> L[Locked until next try] --> A
  C -- tries used up --> Z[Final status, finished]
  C -- cancelled + reason --> X[Cancelled, stock freed]
  C -- confirmed --> T[Courier account, tracking] --> K[Print, scan, pack]
  K --> O[Signed file, stock falls] --> V[Delivered by courier message]
  V --> U[Uncollected] --> B[Net + fee into a safe] --> Q[Month close]
```

Simplified: an order can also be taken back or transferred while it is with an employee.

## Who writes each fact

| Fact | Written by | Evidence |
| --- | --- | --- |
| Assignment | Person, rule, set-time job, transfer, automation | `G:call-center`, `G:automations` |
| Order status before the warehouse | Caller, manager, automation, customer's reply, store cancellation | `G:orders`, `G:integrations` |
| Distributed to shipped | Warehouse acts | `G:warehouse` |
| Delivered | Courier message | `G:integrations` |
| Failed attempt, customer refused, wrong data | Courier message, on the **shipment only** | `G:integrations` |
| Order status *failed delivery* | Unknown | – |
| Collection | Person or Excel file, never the courier's message | `G:accounts` |
| Refund from the store | Not received | `G:integrations` |

## Stock

| Moment | Effect | Evidence |
| --- | --- | --- |
| Confirmed | Reserved, or deducted, by setting | `G:settings` |
| Outgoing confirmed | Shelf and reservation fall | `G:warehouse`, `G:products` |
| Cancelled or returned | Reservation freed | `G:orders` |
| Purchase accepted | Rises; average cost updated | `G:purchases` |
| Return file saved | Rises by the restock number only | `G:warehouse` |

## What feeds the figures

| Figure | Basis | Evidence |
| --- | --- | --- |
| Dashboard cards, order chart | Orders **created** in the period, by their stage today; customer shipping included | `G:dashboard` |
| Profit table | Orders **delivered** in the period; no shipping | `G:dashboard` |
| Profit | Price minus product cost; courier fees and ads are not mentioned | `G:dashboard` |
| Confirmation rate | Orders confirmed at any point, over all orders | `G:dashboard` |
| Month close | Revenue − costs − expenses | `G:accounts` |

So three profit figures can differ on purpose (**Inferred** from the definitions).

## Store updates

- Four switches per store, all on by default: order status and payment status, each way. They affect existing orders only.
- Bulk status sync: 500 orders, runs in the background, history of 90 days, **not Shopify**.
- Stock and variant sync to stores is **off** and shown as coming soon.
- Outgoing webhooks: the guides disagree; see [limitations](MADAR_LIMITATIONS_AND_UNVERIFIED_AREAS.md).
