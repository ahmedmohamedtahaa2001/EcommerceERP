# SATURN V2: target architecture

2026-12-29. Builds on the [release's target](../MADAR_INSPIRED_SATURN_TARGET_ARCHITECTURE.md); it does not replace it. Today's state: [architecture map](CURRENT_ARCHITECTURE_MAP.md), [state machines](STATE_MACHINES.md), [events](EVENTS_AND_JOBS.md), [permissions](PERMISSION_MATRIX.md). Reasons per capability: [matrix](../../product/saturn-v2/SATURN_VS_MADAR_CAPABILITY_MATRIX.md).

## The idea

An order keeps its **12 statuses**. Work on an order is a **separate record with an owner, a next step and an outcome**. Madar puts call and packing results into 22 order statuses; SATURN does not, because one status cannot say both where the order is and what a person last did.

```mermaid
flowchart LR
  O[Order<br/>12 statuses] --> T[Confirmation task<br/>owner, next call]
  T --> C[Calls<br/>result, note, who]
  O --> H[Handover<br/>planned]
  O --> S[Shipment<br/>courier's facts]
  S --> P[Payout<br/>planned]
  O --> E[Exception<br/>waiting for whom]
  T & S & E --> L[(Order events<br/>one timeline)]
```

## Modules

No new bounded context. Each addition extends the module that already owns the data.

| Addition | Context and module | State |
| --- | --- | --- |
| Call queue, calls, cancel reasons | `sales/confirmations`, `sales/orders`, `sales/risk` | Built on this branch |
| Honest support reply | `support/inbox` | Planned |
| Handover sheet | `inventory/warehouse` | Planned |
| Sellable stock while goods wait | `inventory/receiving`, `catalog/availability` | Planned |
| "Waiting for whom" on problems | `sales/orders` (exceptions) | Planned |
| Courier payouts, cash boxes | `finance` | Planned |

## State changes of the task

```mermaid
stateDiagram-v2
  [*] --> pending: order validated
  needs_agent --> needs_agent: another call
  pending --> needs_agent: a call was made, or messages used up
  pending --> resolved: confirmed, cancelled
  needs_agent --> resolved: confirmed, cancelled
  pending --> resolved: order decided elsewhere
  needs_agent --> resolved: order decided elsewhere
```

## Permissions

V2 uses the keys that exist. Proposed later, each needing the owner's decision:

| Right | Today | Proposal |
| --- | --- | --- |
| Give work to someone else | `users:write` | A key of its own |
| Cancel an order | Any `orders:write`; `orders:cancel` is not checked | Check `orders:cancel` (support would lose it) |
| See phone numbers | Everyone who may read orders | Check `customers:read_pii` (viewer and finance would lose them) |

## Decisions

[ADR-1 to ADR-4](DECISIONS.md)
