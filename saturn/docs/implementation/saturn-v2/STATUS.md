# SATURN V2: implementation status

2026-12-29. Branch `feature/saturn-v2-operations`, on top of `release/operations-integrity`. Local only.

## Stages

| Capability | Researched | Designed | Built locally | Tested locally | Reviewed | Preview | Production |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Call queue, calls, follow-ups, cancel reasons | Yes | Yes | Yes | Yes | Yes: ship | No | No |
| Honest results (support reply, empty engine) | Yes | Direction only | No | No | No | No | No |
| Handover sheet, sellable stock | Yes | Direction only | No | No | No | No | No |
| "Waiting for whom", filtered export, bulk preview | Yes | Direction only | No | No | No | No | No |
| Payouts, cash boxes, supplier balances | Yes | Direction only | No | No | No | No | No |

There is no preview environment.

## What was built

| Part | Where |
| --- | --- |
| Rules | `packages/domain/src/call-queue.ts` |
| Database | `supabase/migrations/20270102000100_call_queue.sql` |
| API | `sales/confirmations/{service,queue-service,routes}.ts`; `sales/orders` and `sales/risk` for reasons and one open task |
| Console | `pages/confirmations/`, `components/cancel-reason/`, order page and bulk bar |
| Specification | [CALL_QUEUE.md](../../product/saturn-v2/CALL_QUEUE.md) |

## Evidence

| Check | Result |
| --- | --- |
| API and package tests, with a database | 1,941 passed, 0 failed, 3 skipped |
| Console tests | 387 passed |
| Lint, typecheck, build | Clean |
| Browser workflows | 14 passed: paging, two people pressing Next, no answer, cancel with reason, call back and confirm, take, give back, search, manager moves, colleague on the call, order confirmed elsewhere, order page, bulk cancel, slow save, emptied page, server down, Arabic on a phone |
| Pages by role | 8 roles × 5 pages, Arabic and English, 1440 and 390 px: no overflow, missing text or errors |
| Migration on 12,000 made-up orders | 37 ms; only open tasks of decided orders changed (independent reviewer) |

Screens: [queue](screenshots/01-queue.png), [call](screenshots/02-call.png), [reason](screenshots/03-cancel-reason.png), [timeline](screenshots/04-order-timeline.png), [move](screenshots/05-manager-moves.png), [Arabic phone](screenshots/06-arabic-phone.png), [Arabic call](screenshots/07-arabic-phone-call.png). All names and numbers are made up.

## Review

An agent that did not write the code tried to break it. First answer: **fix first**, no severe finding, six real ones: an empty page while customers waited, a message to a customer just taken, a change request that could lose its problem, customers stuck with someone who left, messages to orders a "yes" could not confirm, and a slow save closing the next customer. All are fixed, each with a test or a browser check. Second answer: **ship**, with four small points: two are fixed (a changed role, deleting call history), two are listed as limits.

## Known limits

See the [specification](../../product/saturn-v2/CALL_QUEUE.md#known-limits). Also:

- Real WhatsApp messages and live data were not tried.
- Support can cancel orders, and viewer and finance see phone numbers, as on live today. Both are the owner's decision.
- The sandbox reset does not work for a signed-in owner. It already failed before V2, and it is switched off in production.
- Finance can still change a task's owner through direct database access; the API refuses it.

## Before this can go live

1. The operations release goes first; this branch contains it.
2. One migration (`20270102000100`), with approval.
3. The first automatic messages go to every validated cash order from the last 14 days that has an open question. Count them first.
