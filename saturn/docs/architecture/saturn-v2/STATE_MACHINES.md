# State machines as they are in the code

2026-12-29, `c1ff82538f`. `C/` = `saturn/apps/api/src/contexts/`. Read from code and from a migrated database; not run. Related: [order lifecycle](../ORDER_FULFILLMENT_LIFECYCLE.md), [courier cash](../COD_AND_COURIER_FEE_SEMANTICS.md), [Bosta create](../../integrations/BOSTA_CREATE_GUARANTEES.md).

| Machine | Enforced by | Database check on the value? |
| --- | --- | --- |
| Order | Shared table + expected status on write | No |
| Confirmation task | Service code | No |
| Shipment | Bosta mapping rules | No |
| Shipment request | Guard + unique index | No |
| Return | Transition map, row lock | No (inspection outcomes: yes) |
| COD payment | **Database trigger** | Trigger sets it |
| Exception | Service code | No |
| Approval | Service code | Yes |
| Stock reservation | Guarded update | No |
| Purchase order | Transition map | No |
| Ticket | **Nothing**: any status to any other | – |

## Order

`packages/domain/src/order-state-machine.ts:47-63`.

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> validated
  pending --> on_hold
  pending --> cancelled
  validated --> confirmed
  validated --> on_hold
  validated --> cancelled
  on_hold --> validated
  on_hold --> cancelled
  confirmed --> allocated
  confirmed --> cancelled
  allocated --> label_created
  allocated --> cancelled
  label_created --> shipped
  shipped --> out_for_delivery
  shipped --> returned_to_sender
  out_for_delivery --> delivered
  out_for_delivery --> returned_to_sender
  delivered --> closed
  returned_to_sender --> closed
  cancelled --> [*]
  closed --> [*]
```

| Rule | Where |
| --- | --- |
| `validated` only through the validate action, which reserves stock | `C/sales/orders/lifecycle-service.ts:85` |
| `label_created` needs a shipment | `:98` |
| A change is refused if the order moved since it was read | `C/sales/orders/pg-store.ts:689` |
| Cancel frees stock; shipped takes it off on hand. **Both after the status is saved, in another transaction** | `lifecycle-service.ts:109-116` |
| Bosta and Shopify may pass through steps, marked `implied` | `C/integration/integrations/bosta/status.ts:69`, `shopify/order-sync.ts:90-115` |

Gap: an order with a label that never shipped cannot be cancelled.

## COD confirmation task

`C/sales/confirmations/service.ts`, `C/sales/risk/service.ts:179`.

```mermaid
stateDiagram-v2
  [*] --> pending: COD order validated
  pending --> pending: message sent, or no answer (under 3)
  pending --> needs_agent: 3 no-answers, or 3 messages unanswered
  needs_agent --> needs_agent: no answer (3 or more)
  needs_agent --> pending: no answer (under 3)
  pending --> resolved: confirmed, cancelled, changed
  needs_agent --> resolved: confirmed, cancelled, changed
```

`needs_agent → pending` is a side effect, not a design. The task does not follow the order: see [traps](CALL_QUEUE_STARTING_POINT.md#11-traps).

## Shipment

Values: `packages/integrations/src/shipping.ts:13`. Bosta rules: `bosta/status.ts:9-122`.

```mermaid
stateDiagram-v2
  [*] --> label_created
  label_created --> handed_to_carrier
  handed_to_carrier --> carrier_accepted
  carrier_accepted --> in_transit
  in_transit --> arrived_hub
  arrived_hub --> out_for_delivery
  out_for_delivery --> delivery_exception
  delivery_exception --> out_for_delivery
  out_for_delivery --> delivered
  out_for_delivery --> returned_to_sender
  label_created --> cancelled
  in_transit --> lost_claim_required
```

The arrows show the usual path; the code has **no transition table**. The rules are: an older update never changes the status, and a final one (`delivered`, `returned_to_sender`, `cancelled`, `lost_claim_required`) is not reopened by a non-final one. A cancelled shipment does not cancel the order. How it was linked is stored apart (`link_method`: created, Shopify tracking, reference, phone and amount, manual).

## Shipment request (one create call to Bosta)

`bosta/create-guard.ts`; full rules in [BOSTA_CREATE_GUARANTEES](../../integrations/BOSTA_CREATE_GUARANTEES.md).

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> succeeded
  pending --> failed: Bosta refused
  pending --> unknown: timeout or unclear
  unknown --> succeeded: parcel found
  unknown --> released: a person decides, after 30 min
  succeeded --> superseded
  succeeded --> unknown: a matched parcel is later cancelled
```

Only one open request (`pending` or `unknown`) per order. The last arrow was added in `922e5df6b0` and is taken from the Bosta document, not read in code.

## Return, inspection, refund

`C/fulfillment/returns/service.ts:527-538`; inspection `:671`; refused parcels `:767`.

```mermaid
stateDiagram-v2
  [*] --> requested
  requested --> approved
  approved --> label_issued
  label_issued --> in_transit_back
  in_transit_back --> received
  received --> inspected: some units wait for repair
  received --> dispositioned: inspection complete
  inspected --> dispositioned: repair decided
  dispositioned --> closed
  [*] --> received: refused parcel scanned in
```

- The generic transition route also allows `received → inspected` with **no quantities**. `inspect` is the real way.
- Inspection outcome per unit: `sellable`, `damaged`, `needs_repair`, `rejected`; a repaired unit later becomes one of the others. Only `sellable` adds stock, and it needs a location.
- `label_issued` reserves an exchange item **after** the status is saved. Out of stock opens `EXCHANGE_OUT_OF_STOCK`.
- Refund: waits for approval → approved → released. Above a limit a second person must approve.

## COD payment

Triggers `trg_payment_collection_status` and `trg_payment_follows_total` (`20261229000100`, `20261228000200`).

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> partially_collected: collected more than 0, less than due
  pending --> collected: collected covers the due
  partially_collected --> collected
  collected --> partially_collected: due rises or a correction
```

For COD the database works the status out from `collected_minor` and `amount_minor`, whatever the code writes. `failed`, `returned` and prepaid payments are left alone. A higher order total raises the due; a refund does not lower the cash the courier owes.

## Exception

```mermaid
stateDiagram-v2
  [*] --> open: due in 24 h
  open --> open: assigned (owner_id)
  open --> resolved: by a person, or closed automatically
```

Automatic closing covers only the six validation codes (`validation-service.ts:36`). Only the shipment-review codes are limited to one open per order.

## Approval

`C/automation/approvals/service.ts`: `pending → approved | rejected | cancelled`. A kind acts only if a handler is registered; today only `quote.discount` has one (`C/sales/quotes/service.ts:82`). Any other kind is recorded and nothing more. The owner may approve their own request.

## Stock reservation

`C/inventory/stock/reservation-service.ts`.

```mermaid
stateDiagram-v2
  [*] --> active
  active --> released: order cancelled, or by hand
  active --> released: shipped (reason RESERVATION_FULFILLED, on hand falls)
  active --> expired: hand-made ones, checked every minute
```

`released` covers both "given back" and "shipped"; only the movement reason tells them apart.

## Purchase order

`C/inventory/suppliers/service.ts:42-57`.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> pending_approval
  pending_approval --> sent
  sent --> acknowledged
  acknowledged --> confirmed
  confirmed --> partially_shipped
  confirmed --> shipped
  partially_shipped --> shipped
  shipped --> in_transit
  in_transit --> arrived
  arrived --> partially_received
  arrived --> received
  partially_received --> received
  received --> closed
  draft --> cancelled
  pending_approval --> cancelled
  sent --> cancelled
  exception --> cancelled
```

`exception` can be reached from `sent` through `partially_received`, and its only way out is `cancelled`.
