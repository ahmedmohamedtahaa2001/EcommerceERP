# Orders module

How orders work in SATURN: what the module owns, how an order moves, and what it says to and takes from the other modules.
Store sync, money and repair: [orders-operations.md](orders-operations.md). Events and flows in general: [events-and-automation.md](events-and-automation.md).

## 1. What is where

Code: `apps/api/src/contexts/sales/orders/`.

| Part | File | Job |
| --- | --- | --- |
| States and allowed moves | `packages/domain/src/order-state-machine.ts` | the one table of moves |
| What a person may do now, and why not | `packages/domain/src/order-actions.ts` | the API sends the answer (`actions`); screens only show it |
| Making orders | `service.ts`, `pricing.ts` | same request twice makes one order (`Idempotency-Key`); prices from the catalog |
| The check | `validation-service.ts` | address, phone, products, payment, stock; holds the stock |
| Moves | `lifecycle-service.ts` | every change of state, by a person, a flow, the store or the courier |
| Cancelling | `cancellation-service.ts`, `cancellation-facts.ts` | what stands in the way, requests and approval |
| Changing address and items | `edit-service.ts` | refuses when somebody changed it since (`seen`) |
| Possible duplicates | `duplicate-detection-service.ts` | same customer and items within 24 hours around the order's own date |
| Problems ("exceptions") | `exception-service.ts`, `exception-routes.ts` | what needs a person, by when, whose it is |
| List, totals, download | `window.ts`, `pg-store.ts` | one set of filters for all three |
| What other modules know about an order | `related-store.ts` | reading only, for the order page |

## 2. Lifecycle

```
pending ──► validated ──► confirmed ──► allocated ──► label_created ──► shipped ──► out_for_delivery ──► delivered ──► closed
   │            │              │             │                             │                 │
   ├► on_hold ◄─┤              │             │                             └────────┬────────┘
   │     └──► validated        │             │                                      ▼
   └─────────── cancelled ◄────┴─────────────┘                            returned_to_sender ──► closed
```

- **One check at a time per order.** The check takes a lock. An order that moved meanwhile is not moved back: the answer is 409 and nothing stays held.
- **Stock is held once.** The hold and the move to `validated` are one transaction (`inventory/stock/hold-order.ts`, `app_hold_order_stock` in the database). What was held before is freed in the same step. If one item can't be held, nothing is. If the items changed during the check, it starts again, three times at most. A person who sees no warehouse doesn't hold the same stock twice.
- **Balance rows are locked in one order** (product, place, `reserved` before `on_hand`), everywhere. New code that touches several balances must keep to it, or two of them can wait for each other. Transfers and restocking after an inspection follow it too. If the database still has to stop a check, it is done again.
- **Screens send the status they saw** (`expectedFrom`). If the order moved since, the move is refused.
- **Editing items** works while the order is `pending` or `on_hold`. Stock held for an order on hold is freed by the edit, and the next check holds the new items.
- **`label_created`** needs a parcel. It comes from the Shipments module.
- **Shipped and later moves can't be taken back**, so the console asks once more.

## 3. Who owns what

| Fact | Owner | Orders may |
| --- | --- | --- |
| State, items, address, problems of an order | Orders | everything |
| Money due, collected, refunded | Payments, Returns (refund requests) | show it. Never work it out from a state |
| Parcels | Shipments | show them, and react to what the courier reports |
| Returns and inspection | Returns | show progress. `returned_to_sender` is not a finished return |
| Stock | Inventory | ask for a hold, free it, ship it, through Inventory's own services |
| Calls, queue, who calls whom | Call centre (`sales/confirmations`) | show the last call |
| Products | Catalog | point an unknown store item at a product a person chose |
| The store's copy | Integration (Shopify) | show what differs |
| When things happen by themselves | Automation | emit events, accept actions under its own rules |

Which module may import which: `contexts/context-map.ts`, enforced by a test.

### Connections

| With | How |
| --- | --- |
| Payments | `cancellation-facts.ts` and `collection-sql.ts` are read. Collecting is done only by the payment rules |
| Shipments | `ShipmentService` and the courier report moves through `OrderLifecycleService` |
| Returns | `start_return` opens a return in `ReturnsService`; units come back to stock only after inspection |
| Inventory | `holdOrderStock` for the check, `ReservationService.releaseForOrder` and `fulfillForOrder` after it |
| Call centre | a call that ends with "confirmed" or "cancelled" moves the order through the same services |
| Support | tickets carry the order id |
| Automation | section 4 |
| Reading only | `GET /v1/orders/:id/related` |

## 4. Events and actions

Written in the same transaction as the change, by database triggers (`packages/contracts/src/domain-events.ts`).

| Event | When |
| --- | --- |
| `order.created` | an order exists, from any channel |
| `order.status_changed` | it moved |
| `order.edited` | a person changed the address or the items |
| `problem.opened`, `problem.resolved` | something needs a person; it is dealt with. Carries the reason |

Flows can start from each of these. A problem can be narrowed to one reason, including the three about the store: `SHOPIFY_ITEMS_DIFFER`, `SHOPIFY_ADDRESS_CHANGED`, `SHOPIFY_PHONE_CHANGED`.

Actions a flow may take on an order go through the module's own services (`operations/flow-ports.ts`): change the state, cancel or ask for it, tag, note, open a problem. A move the table does not allow is refused for a flow as it is for a person.

## 5. API

| Route | Right | |
| --- | --- | --- |
| `GET /v1/orders`, `/summary`, `/:id`, `/:id/events` | `orders:read` | `/:id` also gives `actions` |
| `GET /v1/orders/:id/related` | `orders:read` | refunds need `refunds:read`; tickets and other orders need `customers:read`. A part you may not see is `null`, not empty |
| `GET /v1/orders/:id/sync` | `orders:read` | the order and its store |
| `POST /v1/orders/:id/sync/edits/:editId` | `orders:write`, a signed-in person | `send` or `drop` |
| `GET /v1/orders/check-locations` | `orders:write` | names of the warehouses where this person may hold stock |
| `POST /v1/orders/:id/validate`, `/transition`, `/events`; `PUT …/address`, `…/lines` | `orders:write` | |
| `POST /v1/integrations/shopify/product-matches` | `products:write` | which product an unknown item is; `item` tells sizes without a SKU apart, `orderId` names the order it was seen on |
| `POST /v1/exceptions/:id/assign` | `orders:write` | only to an active member of the business |

Errors a caller should expect: `invalid-transition` (the order moved), `order-changed-meanwhile` (somebody edited it), `busy` (somebody is checking it; try again), `cancel-waiting`, `item-at-two-prices`.

## 6. Permissions

- Rows are protected by the database as well (row-level security), per business.
- Without `customers:read` the name, phone and address are hidden, and the screen says "hidden", not "missing".
- Phones are also found by search only for people who may read them.
- **Stock is held only where the person is assigned**, or anywhere with "all warehouses" in their role. Others get `not-your-warehouse` and the order stays as it was. Checking again keeps a hold that exists already.
- Cancelling follows the access policy of the business (`cancellation-service.ts`).
- Only a signed-in person's edits go to the store. Programs and background work never send any.

## 7. Tests

| File in `apps/api/tests` | Covers |
| --- | --- |
| `order-checking.integration` | the check under concurrency, crashes and changes meanwhile; stock held once |
| `order-rules.integration` | moves, calls that count, refunds and tasks for unknown orders |
| `order-store-sync.integration` | matching products, differences with the store, conflicts of edits, held orders, duplicates by date |
| `order-page.integration` | related facts, other businesses, hidden parts, search, assigning |
| `domain-events.integration` | from a change in the store to a problem, a flow and a ticket |
| `shopify-long-orders`, `shopify-two-way` | large orders, delivery states, echo prevention |

Run them with `RUN_DB_TESTS=1` against a local database only.

## 8. Limits

- `label_created` can't be cancelled, also when its parcel was cancelled. `confirmed` can't be put on hold.
- Under today's access policy a cancellation from the console does not look at a parcel on its way or paid money; the newer policy does.
- There are no own statuses, no exchange order, and no deleting of orders.
- A store order that did not enter can't be set aside with a reason.
- Shopify's test orders enter as real orders.
- A name changed on the order in Shopify is not taken over.
