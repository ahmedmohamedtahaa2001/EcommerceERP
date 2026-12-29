# Events, queues and timers

2026-12-29, `c1ff82538f`. `C/` = `saturn/apps/api/src/contexts/`, `I/` = `saturn/apps/api/src/infrastructure/`. Read, not run. Background: [data architecture](../SATURN_DATA_ARCHITECTURE.md), [data flow](../data-flow.md).

**Summary:** what comes in from Shopify and Bosta, and what people send to Shopify, is durable. SATURN's own domain events are not usable yet: rows are written and never delivered. Do not build a feature that depends on them until the worker runs.

## 1. Channels

| Channel | Durable | Works | Retries | Repeat protection |
| --- | --- | --- | --- | --- |
| `integration_inbox`: Shopify orders and changes, Bosta updates | Yes | Yes | 8, then `dead` | Provider event id |
| `shopify_pending_writes`: people's edits to Shopify | Yes, written by triggers in the same transaction | Yes | 5, at about 1, 5, 15, 60 min | One waiting edit per item; unchanged ones end as `skipped` |
| `order_events` | Yes | Yes: timeline, recipes, Shopify trigger | – | Row lock in `updateStatus` |
| `outbox_events` | Yes | **No: nothing delivers it** | – | – |
| Outbound webhooks | Table only | **No: nothing is queued or sent** | Backoff written, never used | – |
| `EventBus` (`I/realtime/event-bus.ts`) | No | Yes: refreshes screens | None | Joined over 400 ms |
| WhatsApp replies (`C/integration/connections/routes.ts:201`) | **No** | Yes | None: errors are logged, provider gets 200 | **None** |

## 2. Domain events

| Event | Written by | Read by |
| --- | --- | --- |
| `exception.overdue` | `C/sales/orders/pg-exception-store.ts:207`, only from `sweepOverdue`, which has **no timer or route** | Nobody |
| `product.created`, `product.deleted` | `C/catalog/catalog/pg-store.ts:157`, `:410` | Nobody |

`startEventWorker` (`I/events/worker.ts:27`) has no caller in `server.ts` or `wiring.ts`; only tests use the dispatcher. No order, call, shipment, stock or payment event exists in the outbox.

What stands in for them today:

| Need | Mechanism |
| --- | --- |
| Order validated → open a confirmation | Direct callback, `wiring.ts:280`, **after** the order is saved. A crash between loses the task |
| Order status → Shopify | Trigger on `order_events`, people only |
| Order status → customer message | Recipes read `order_events` every 2 min |
| Order total → payment due | Trigger on `orders` |

## 3. Timers

All in `wiring.ts`, off in tests, each under a database lock so two servers do not both run it (`I/jobs/exclusive.ts`).

| Job | Every | Settings | If it fails |
| --- | --- | --- | --- |
| Shopify and Bosta sync (`C/integration/sync/scheduler`) | 60 min, or about 20 s after a change; at least 60 s apart | `SYNC_INTERVAL_MINUTES` | Next run |
| Webhook inbox | 5 s | – | Retried, 8 times |
| Bosta sync :712 | 10 min | `BOSTA_SYNC_MINUTES` | Next run |
| Confirmation messages :758 | 5 min | `CONFIRMATION_FOLLOWUP_MINUTES`, `_HOURS` (4), `CONFIRMATION_MAX_SENDS` (3) | Same task retried every 5 min, no limit |
| Unanswered leads :794 | 60 s | `LEAD_RESPONSE_MINUTES` (30) | Next run |
| Reservation expiry :819 | 60 s | – | Next run |
| Morning report :843 | Checked every 10 min | `DIGEST_DISABLED` | Next check |
| Recipes :867 | 2 min | `RECIPES_DISABLED` | A failed message is recorded once and **not retried** |

**No timer exists for:** overdue exceptions, overdue tickets (route only, `C/support/inbox/routes.ts:116`), outbox, outbound webhooks, failed-message replay.

## 4. Idempotency

| Action | Protection | Hole |
| --- | --- | --- |
| Create order | `Idempotency-Key` required | – |
| Shopify order import | Shopify order id | – |
| Bosta create | One open request per order | After 30 min a person may send again |
| Notification | One per order and template, claimed **before** sending; released on error | – |
| Recipe message | Unique per recipe and event, recorded **after** sending | A crash between sends it twice |
| Confirmation message | None | Two clicks, or a click and the timer, send twice |
| Confirmation answer | "Already answered" check, no row lock | Two at once both pass |
| Open confirmation | Check, then insert | Two at once make two |

## 5. For V2

1. A row in `order_events`, written with the change itself, is today's only dependable event. The call queue should use it.
2. Turn the outbox on before relying on it: start the worker, decide what to do with rows already waiting (old `product.*` events must not all fire at once), and make each reader safe to repeat.
3. Until then, do not offer outbound webhooks as a working feature.
4. New timers: use the database lock, a per-business limit, and backoff on failure.
