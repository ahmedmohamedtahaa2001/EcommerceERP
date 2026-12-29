# V2 decisions

2026-12-29. Decided by the builder within the owner's brief; the owner can change any of them.

## ADR-1. Work results are not order statuses

- **Context:** Madar has 22 statuses, many of them call results.
- **Decision:** the 12 statuses stay. Results live on the task and its calls.
- **Effect:** Shopify and Bosta mapping do not change. Lists filter by task, not by status.

## ADR-2. Extend `cod_tasks`; no new queue table

- **Context:** the table already had `assigned_to` and `cod_attempts`, unused.
- **Decision:** add columns. One open task per order.
- **Effect:** automatic WhatsApp requests and calls share one record, so they do not contradict each other.

## ADR-3. The order moves first, then the call is saved

- **Context:** the order's rules, stock release and Shopify update live in the lifecycle service, which has its own transaction.
- **Decision:** move the order with the status the caller saw as a condition, then save the call.
- **Effect:** two answers at once cannot both win, and no answer is recorded for an order that refused it. **Cost:** a crash between the two loses the call's record, not the order's state.
- **Rejected:** saving the call first. That was the old behaviour and it recorded answers that never happened.

## ADR-4. The database closes a task when the order is decided

- **Context:** orders are decided in many places: Shopify, bulk actions, the order page.
- **Decision:** a trigger on `orders`, not a call in each place.
- **Effect:** a new path cannot forget it. The outcome is `closed_elsewhere`, which counts for nobody.
