# Call queue: what exists, and what will bite

2026-12-29, read at `c1ff82538f` (`feature/saturn-v2-operations`). For the builder of: order → assignment → call attempt → outcome → follow-up → confirmation, or cancellation with a reason → order timeline.

`C/` = `saturn/apps/api/src/contexts/`, `M/` = `saturn/supabase/migrations/`, `W/` = `saturn/apps/web/src/`.
**[read]** = seen in the code. **[ran]** = also tried on a throwaway migrated database. No test suite was run and the live system was not touched. Live figures are quoted from other documents.

**The build started while this was being written.** Uncommitted work (`supabase/migrations/20270102000100_call_queue.sql`, `packages/domain/src/call-queue.ts`, `C/sales/orders/*`) is **not** described or reviewed below. This is the state before it.

## 1. The short version

- The base is there: `cod_tasks` (one row per question to a customer), `cod_attempts` (one row per answer), a page, automatic messages, work locks and a report.
- It is a **shared message list**, not a call queue. `assigned_to` exists but nothing writes or reads it. There is no next-call time, caller on an attempt, or cancel reason.
- **Fix three things before adding to it:** an answer can be saved without the order moving (T1), automatic messages ignore the order's status (T4), and nothing closes a task when the order is decided elsewhere (T3).
- **Old orders:** reports say the live store has 0 tasks and about 4,000 old pending orders. Opening tasks for them would message real customers (T9).

```mermaid
flowchart LR
  V[Order validated, COD] -->|onValidated, wiring.ts:280| T[(cod_tasks pending)]
  T -->|timer, every 5 min| M[WhatsApp / SMS, up to 3]
  M -->|no answer| N[(needs_agent)]
  M -->|customer replies| R[resolve]
  T --> P[Confirmations page]
  N --> P --> R
  R -->|1. own transaction| A[(cod_attempts + task resolved)]
  A -->|2. own transaction| S[source, confirmed_by]
  S -->|3. own transaction| O[order confirmed or cancelled + order_events]
  O -->|person's edit only| Q[Shopify edit queue]
```

## 2. Tables

### `cod_tasks`

| Column | Type | Notes |
| --- | --- | --- |
| `id`, `organization_id` | uuid, not null | Organization: foreign key, cascade |
| `order_id` | uuid, not null | **No foreign key to `orders`** |
| `status` | text, `'pending'` | **No check.** Code uses `pending`, `needs_agent`, `resolved` |
| `channel` | text, `'whatsapp'` | No check |
| `attempts` | int, 0 | Answers recorded, including "no answer". Not messages |
| `outcome` | text, null | No check. `confirmed`, `cancelled`, `changed`; "no answer" lives only on attempts |
| `due_at` | timestamptz, **not null, no default** | Set to now + 24 h; never read by the queue |
| `assigned_to` | uuid → `users`, set null | **Unused** |
| `created_at`, `resolved_at` | timestamptz | |
| `confirmed_by` | uuid → `users`, set null | Who resolved it |
| `source` | text | Check: `customer_reply`, `agent` |
| `sends`, `first_sent_at`, `last_sent_at` | int 0, timestamptz | Messages |
| `last_channel` | text | Check: `whatsapp`, `sms`, `simulated` |

Indexes: `(organization_id, created_at desc, id desc)`, `(organization_id, order_id)` **not unique**, `(organization_id, status)`.

### `cod_attempts`

| Column | Type | Notes |
| --- | --- | --- |
| `id`, `organization_id`, `task_id` | uuid, not null | Both foreign keys cascade |
| `channel`, `outcome` | text, not null | No checks |
| `response` | text, null | Customer's words or the agent's note. **No screen or route shows it** |
| `created_at` | timestamptz | |
| `actor_id` | uuid → `users`, set null | **Never filled** (`C/sales/risk/service.ts:222`) |

Index: `(organization_id, task_id)`.

### Access

| | Rule |
| --- | --- |
| Read, both tables | `orders:read` |
| Insert, update, **delete**, both tables | `orders:update` **or** `payments:record` |
| Grants | `ops_app`: select, insert, update, delete. No triggers on either table |

Any holder of `orders:update` can change any task, whoever owns it. Ownership must be enforced in the service, or by a new policy. **[ran]** a `support` user and a `finance` user could each set `assigned_to` on every task. The API stops finance (no `orders:write`); the database does not.

### Migrations that touch them

| File | What |
| --- | --- |
| `20261119000100_operix_base_schema.sql:291,305` | Both tables, keys, indexes |
| `20261119000200_operix_rbac.sql:433-434` | Policies |
| `20261119000300_finance_and_confirmations.sql:55-61` | `confirmed_by`, `source`, `sends`, sent times, `cod_attempts.actor_id` |
| `20261119000600_provider_connections.sql:87` | `last_channel` |
| `20261201000200_rls_once_per_statement.sql` | Policies rewritten to the once-per-statement form |

The latest migration in the branch is `20261230000200`; a new file must sort after it.

## 3. The code today

### `CodService` (`C/sales/risk/service.ts`)

| Method | Does | Watch |
| --- | --- | --- |
| `createTask` :155 | Plain insert | No check that the order exists, is COD, or already has an open task |
| `recordAttempt` :179 | Adds an attempt, updates the task | Reads at :203 **without `for update`**: two answers at once both succeed. A "no answer" below 3 attempts sets status back to **`pending`** (:214-218), even from `needs_agent` |
| `listTasks` :244 | `/v1/cod-tasks` list | |
| `parseConfirmationReply` :66 | Text to outcome | Looks at the first word, so "لا تمام" can read as a cancellation |
| `collectRiskInputs` :342 | Risk score | A `needs_agent` task raises the customer's risk; reusing that status for ordinary calls changes scores |

Callers: `ConfirmationService`; `RiskGateService` (`C/sales/risk/gate-service.ts:92`, opens a second task without checking); `C/finance/cod/routes.ts`.

### `ConfirmationService` (`C/sales/confirmations/service.ts`)

| Method | Does | Watch |
| --- | --- | --- |
| `openFor` :77 | Opens a task if none is open | Check, then insert: two at once make two tasks. Only caller: `onValidated`, `wiring.ts:280` |
| `list` :92 | Open: task `pending`/`needs_agent` **and** order `pending`/`on_hold`/`validated`. Oldest first | Hard limit of 100, no paging, no filters |
| `send` :138 | Message, then counts it | No order-status check. Two clicks send twice. Simulated sends count |
| `runFollowUps` :181 | First message after 2 min, then every 4 h, 3 in all, then `needs_agent` | See T4 |
| `replyFromPhone` :236 | Finds the **oldest** open task for that phone | See T7 |
| `resolve` :265 | Records the answer, moves the order | See T1 |
| `reply` :320 | Parses text, then `resolve` as the customer | See T6 |
| `report` :339 | Totals, median time, per agent | "No answer" counts only tasks now in `needs_agent` |

### What each outcome does

| Outcome | Task | Order | Timeline |
| --- | --- | --- | --- |
| `confirmed` | resolved | `validated` → `confirmed`; 409 from any other state | "Confirmed by the team" / "Customer answered the confirmation" |
| `cancelled` | resolved | → `cancelled`; stock released afterwards | Always "Customer cancelled at confirmation", even when the agent decided |
| `changed` | resolved | Stays `validated`; opens exception `CONFIRMATION_CHANGE_REQUESTED`, due in 24 h | Nothing |
| `no_answer` | `pending`, or `needs_agent` at 3 | Unchanged | Nothing |

### Routes

| Route | API permission | Audit |
| --- | --- | --- |
| `GET /v1/confirmations?view=` | `orders:read` | – |
| `POST /v1/confirmations/:taskId/send` · `/bulk-send` (max 200) | `orders:write` | `confirmation.sent`, `.bulk_sent` |
| `POST /v1/confirmations/:taskId/resolve` `{outcome, note}` | `orders:write` | `confirmation.resolved` |
| `POST /v1/confirmations/:taskId/reply` `{text}` | `orders:write` | `confirmation.customer_replied` |
| `GET /v1/reports/confirmations` | `reports:read` | – |
| `GET`, `POST /v1/cod-tasks` · `POST /v1/cod-tasks/:id/attempt` | `orders:read` / `orders:write` | `cod_task.created`, `.attempted` |

`/v1/cod-tasks/:id/attempt` accepts "confirmed" and **resolves the task without moving the order**. No caller was found in the web app, MCP server or n8n files. `runFollowUps` sends and escalations are not audited.

### Customer's WhatsApp reply

`C/integration/connections/routes.ts:201-229`: signature check → texts (`messaging.ts:219`; buttons become "1" or "2") → `replyFromPhone`. Failures are only logged and the provider still gets 200. A message that is not understood is dropped, not stored. This path does **not** use the durable webhook inbox.

### Work locks (`C/support/work-locks`)

- Table `work_locks`, one row per item, expires after 120 s, refreshed every 40 s by the screen. Managers can take over.
- Guarded routes are listed by hand in `guard.ts:11-22`. **A new call route is not protected until it is added there.**
- No lock held means no block. API keys are never blocked.
- A lock says "someone has this open now". It is not ownership. Keep both.

## 4. Leads: the pattern to copy

`C/customers/leads/service.ts`, function in `M/20261228000100_lead_rotation.sql`.

| Need | Leads has | For the call queue |
| --- | --- | --- |
| Fair turn | `pickAgent` :122 → `app_next_lead_agent(org)`; row lock on the pointer | **Do not call it.** It requires `customers:update`, reads `leads.routing`, and would move the leads turn. Copy it with its own keys and `orders:update` |
| Why a `security definer` function | Agents cannot write `tenant_settings` (`settings:manage`) | Same reason |
| Off shift | `leads.routing.offShiftUserIds`, a hand-kept list | Same shape. Only the owner can edit it; **a manager cannot** |
| Same person again | `create` :144 gives the previous owner first | Useful for repeat customers |
| Valid assignee | `requireMember` :133 (active member) | Reuse the check; also check the role can call |
| Taking back idle work | `reassignUnanswered` :254, timer each minute | Copy with care: it reports a move even if its guarded update changed 0 rows |
| Transfer, load, scorecard | `reassign` :346, `workload` :418, `agentScorecard` :372 | Copy |
| Fixed reasons | `LOST_REASONS`, checked in `moveStage` :441 | Pattern for cancel reasons |

Rotation goes by turns, not by who has least work. **Nothing in SATURN does "take next"** (`for update skip locked`); that is new.

**Names:** row security on `users` hides coworkers. **[ran]** a support user saw 1 user row but both membership rows. Use `app_member_name(org, user)`, which worked. A plain join to `users` returns no name; `report()` :364 has this problem now.

## 5. Cancelling, and where a reason could go

There is **no reason field anywhere**: only `order_events.note` (free text, ≤ 500).

| # | Path | Note written | Closes the open task? |
| --- | --- | --- | --- |
| 1 | `POST /v1/orders/:id/transition` (`C/sales/orders/routes.ts:38`): order page, optional text | The text | No |
| 2 | Same route, bulk bar (`W/pages/orders/OrdersBulkBar.tsx`), one order at a time | One generic line | No |
| 3 | Confirmation `resolve` / `reply` | Fixed line; the agent's own note goes only to `cod_attempts.response` | Yes |
| 4 | Shopify pull (`shopify/order-sync.ts:183-229`) | "Synced from Shopify (cancelled)". Shopify's reason is not read | No |
| 5 | Duplicate merge (`duplicate-detection-service.ts:135`) | "Duplicate: merged…" | No |
| 6 | MCP `cancel_order` (`apps/mcp/src/client.ts:251`) | The given reason, as a note | No |

Allowed from: `pending`, `validated`, `on_hold`, `confirmed`, `allocated`. Never from `label_created` on.

Shopify is always told `reason: OTHER` (`order-sync.ts:336`), with `restock: true` and `notifyCustomer: false`.

| Place for the reason | For | Against |
| --- | --- | --- |
| `orders.cancel_reason` + optional text | One place for all six paths; easy to count | New column; every path must pass it |
| `order_events.metadata` (exists, jsonb) | No schema change; keeps history | Hard to count; the API exposes only `implied` (`pg-order-event-store.ts:38`) |
| `cod_attempts` | Next to the call | Misses paths 1, 2, 4, 5, 6 |

Suggested: the column on `orders` for counting, and the same code in the event for the story. Set it inside `updateStatus` (`pg-store.ts:668`), the one transaction that writes both the status and the event. Shopify and duplicate merges get their own codes; old cancellations stay empty, not guessed.

## 6. Timeline, audit, exceptions

- **`order_events`:** `event_type` (used: `status_changed`, `note`; no check), `from_status`, `to_status`, `note`, `customer_visible`, `actor_type`, `actor_id`, `source` (check: `user`, `api_key`, `shopify`, `carrier`, `customer`, `automation`, `system`), `metadata`, `created_at`, `recorded_at`.
- **Screen:** `W/pages/orders/order-timeline.ts:43`. An event type it does not know is shown **as its raw code** (:61). A new `call_attempt` event needs a title there in both languages, and the API must pass the needed metadata.
- **Safe to add:** recipes fire on `to_status` and the Shopify trigger on `status_changed`, so an event with another type and no `to_status` triggers neither.
- **Audit:** every changing route calls `recordAudit`. The audit log is read by owner, manager and finance only; agents need the timeline.
- **Exceptions:** due time is a flat 24 h (`exception-sla.ts:7`). `sweepOverdue` (`exception-service.ts:113`) has no timer and no route, only tests. `CONFIRMATION_CHANGE_REQUESTED` is not in `VALIDATION_REASON_CODES` (`validation-service.ts:36`), so nothing closes it when the order moves on, and nothing stops a second one.

## 7. Screens

| Where | Now |
| --- | --- |
| `W/pages/confirmations/ConfirmationsPage.tsx` (332 lines) | Open / answered tabs, bulk send, four figures, lock control, Confirmed / Cancelled / No answer, typed reply, phone link. No reason, note, confirm step on cancel, owner, next time or attempt history |
| Text | `W/pages/finance/i18n.ts`, keys `confirm.*` (:206 ar, :486 en) |
| API client | `W/lib/api/finance.ts:168-183` |
| Menu, route | `W/layout/nav-model.ts:68`, `W/app/router.tsx:282` |
| Start page by role | `W/lib/workspace/role-workspace.ts`: manager and sales agent, not support |
| Dashboard "to confirm" | Counts **orders** in `pending` + `validated` (`C/analytics/dashboard/service.ts:68`), not tasks, and links to the page. With old pending orders the number and the list disagree |
| Bulk confirm on Orders | Confirms without touching the task (T3) |

## 8. Who can do it now

| | sales_agent | support | manager | owner |
| --- | --- | --- | --- | --- |
| See the list and phone | Yes | Yes | Yes | Yes |
| Record an answer | Yes | **Yes** (through `orders:update`) | Yes | Yes |
| Cancel an order | Yes | **Yes**, without holding `orders:cancel` **[ran, database side]** | Yes | Yes |
| See the confirmation report | Yes | No | Yes | Yes |
| Take over a lock | No | No | Yes | Yes |
| Change rotation settings | No | No | **No** | Yes |

There is no permission for "assign". Options: gate assigning on `users:write` (manager, owner; already used for lock take-over), or add `orders:assign`, which needs a migration, `packages/domain/src/rbac.ts`, `permissions.ts` and role grants. Full table: [PERMISSION_MATRIX.md](PERMISSION_MATRIX.md).

## 9. Outside callers

- **MCP:** 10 tools; none use confirmations. `cancel_order` uses the transition route.
- **n8n:** none of the six files in `automations/n8n` call confirmations or cod-tasks.
- **Recipes** (`C/automation/recipes`) read `order_events`: moving an order to `confirmed` can send the customer a message if that recipe is on.

So the API can change shape with only the web page to follow. Keep the existing routes working for the length of a deploy.

## 10. Tests that pin today's behaviour

| Test (`apps/api/tests/`) | Pins |
| --- | --- |
| `confirmations-dashboard.integration` | Validated COD order appears; send counts 1; "تمام يا فندم" confirms; a second answer is 422; "لأ" cancels and frees stock; nonsense is not understood; report totals; dashboard count |
| `connections.integration` :235-265 | Follow-up timing, three sends, then `needs_agent` |
| `cod-risk-settlement-routing` :294-323 | **Makes a task with a random order id**; three no-answers → `needs_agent`; then confirmed. Breaks if `order_id` gets a foreign key |
| `confirmation-reply` | Reply parsing |
| `work-locks.integration` | Locks on tasks |
| `order-lifecycle.integration`, `recipes.integration` | Moves, stock release, messages |
| `list-contract` | Shape of `/v1/cod-tasks` |
| `lead-routing.integration`, `stock-and-leads-permissions.integration` | Rotation, by role |
| `audit-coverage`, `data-flow-invariants`, `context-map` | Audit on each changing route; a **new** route file with a POST and no idempotency or outbox call fails unless added to the baseline; allowed imports |
| Web | **None** for the Confirmations page |

`sales` may import `automation`, `finance`, `integration`, `inventory`, `support`; **not** `customers`. Copy the leads code, or move the shared part to `platform`.

## 11. Traps

| # | Trap | Evidence |
| --- | --- | --- |
| **T1** | **Answer saved, order not moved.** `resolve` uses three transactions. If the order changed in between, or is already `label_created`, the task says "cancelled" and the order carries on. A retry gets "already answered" | `confirmations/service.ts:284-306` [read] |
| **T2** | **Double answers and double tasks.** No row lock in `recordAttempt`, no unique open task per order; three places open tasks | `risk/service.ts:203`, `:155`; `gate-service.ts:92` [read]; two open tasks for one order accepted [ran] |
| **T3** | **Tasks outlive the decision.** Five of the six cancel paths, and bulk or manual confirm, leave the task open | Section 5 [read] |
| **T4** | **Messages for orders already decided.** `runFollowUps` looks only at the task. After T3 it still asks "reply 1 or 2", and a "2" **cancels a confirmed or allocated order**. It also ignores ownership, any planned call and the time of night, and retries a failed send every 5 min for ever | `confirmations/service.ts:181-230` [read] |
| **T5** | **"No answer" puts a task back in the messaging pool** (`pending`) while attempts < 3, so an agent's planned call would compete with an automatic message | `risk/service.ts:214` [read] |
| **T6** | **Who cancelled decides whether Shopify hears.** The trigger queues only `actor_type = 'user'`. A customer's reply, or a reply an agent types in for them, moves the order in SATURN only. An agent's cancel is queued, and reaches the real shop if that shop is in `SHOPIFY_WRITE_SHOPS` | `trg_queue_order_status`, `M/20261210000500` [read] |
| **T7** | **A reply can hit the wrong order.** Oldest open task for the phone, whichever message was answered; no check of the provider's message id, so a repeated delivery can answer the next order | `confirmations/service.ts:246` [read] |
| **T8** | **"Changed" is a dead end.** Task closed, order still `validated`, no longer in the list, cannot be validated again without going on hold, and its items cannot be edited (`edit-service.ts:10`: only `pending`, `on_hold`, no reserved stock) | [read] |
| **T9** | **Old orders.** Imports do not open tasks (`shopify/service.ts:780+`). But validating old orders in bulk opens them, reserves stock, and, if WhatsApp is connected, messages those customers within about 7 minutes. Reports: 0 tasks, 4,122 pending, plus 71 historical orders that must not be touched | [read]; figures from [live findings](../../research/2026-12-28-live-store-findings.md) and [lifecycle](../ORDER_FULFILLMENT_LIFECYCLE.md) |
| **T10** | **Old code on the new schema.** Migrations go live before the code. New columns must be nullable or have defaults. A new status is invisible to old `list`, and old `openFor` would open a second task. A unique index makes old inserts fail **after** the order is already validated, so staff see an error for something that worked | [read] |
| **T11** | **Existing duplicates** stop a unique index from being built. Settle them in the migration first | [read] |
| **T12** | **API key ids are not user ids.** Writing one into `actor_id` or `assigned_to` breaks the foreign key. Keep `null` plus a channel | `resolve` :289 already does this |
| **T13** | **Stock release is after the cancel**, in another transaction. A failure there leaves a cancelled order holding stock | `lifecycle-service.ts:106-112` [read] |
| **T14** | **Confirming is one status only.** An order must be `validated`; on `on_hold` or `pending` the agent gets 409 after the customer already said yes | :277 [read] |

## 12. Gaps

Owner in use · next call time · caller on an attempt · cancel reasons · take next · assign and transfer · load per person · shift for orders · attempt on the timeline · attempt history in the API · quiet hours · limit on old orders · paging and filters · page tests.

## 13. A safe order of work

A suggestion, not a decision.

1. **Make the answer one transaction.** Lock the order, then the task (same order everywhere); write attempt, task, order status and event together, or nothing. If a trigger on `orders` also closes tasks, it locks order then task: code that locks the task first can deadlock with it, and moving the order before saving the answer would let the trigger overwrite the outcome. Release stock in the same transaction if it can be done, else record that it is owed.
2. **Close the task when the order leaves `pending` / `on_hold` / `validated`,** inside `updateStatus`, so all paths are covered. Use a distinct outcome such as `closed_elsewhere`, and leave it out of agent results. The report's rates must ignore it.
3. **Follow-ups:** join the order; send only while it still waits; skip owned tasks and those with a planned call; add quiet hours and backoff.
4. **Schema, additive:** on `cod_tasks`: `next_attempt_at`, `assigned_at`; on `orders`: the reason code and text; one open task per order (partial unique index, after clean-up, with `on conflict do nothing` in `openFor` and the risk gate). Use the existing `assigned_to` and `actor_id`.
5. **Keep an agent's tasks in `needs_agent`** with a `next_attempt_at`, rather than inventing a status. Old code lists that status and never messages it. Then stop `recordAttempt` from going back to `pending`, and stop the risk score from reading every `needs_agent` as "no answer".
6. **Take next:** one statement with `for update skip locked`, due tasks first. **Assign:** guard on the current owner so two managers cannot both win.
7. **Old orders:** a start date below which no task opens, and a separate switch for automatic messages. Never open tasks from a migration.
8. **Timeline:** `call_attempt` event with outcome, next time and caller.

Tests worth writing first: two agents take next at once; two answers at once; order cancelled in Shopify while the agent saves "confirmed"; bulk confirm, then the timer; a customer replies "2" after confirmation; repeated WhatsApp delivery; old order validated; the previous release's inserts against the new schema.
