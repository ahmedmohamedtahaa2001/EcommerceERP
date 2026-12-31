# Call queue: specification

Order → assignment → call → outcome → follow-up → confirmed or cancelled → order timeline.

It extends the Confirmations module that SATURN already had (`sales/confirmations`, tables `cod_tasks` and `cod_attempts`). There is no second queue.

## How it works

1. A validated cash-on-delivery order has one open task.
2. **Next customer** hands out one customer, with every order they are waiting on: the person's own first, then promised callbacks, then other planned calls, then whoever waits longest. **One customer has one caller.** Two people pressing together get two customers, and nobody gets a customer a colleague is talking to.
3. The person calls and records how it ended:

| Result | Order | Task |
| --- | --- | --- |
| Confirmed | `confirmed` (only from `validated`) | Closed |
| Cancelled, with a reason | `cancelled`, stock freed | Closed |
| Wants a change, with a note | Stays, with one open problem on Exceptions | "Needs a decision" |
| No answer, busy, switched off | Stays | Next call planned; after 6 unanswered calls (a setting, 2 to 12) "Needs a decision" |
| Call back later, with a time | Stays | Next call at that time |
| Wrong number | Stays | "Needs a decision" |

4. If the order is decided elsewhere (order page, Shopify, bulk action), the database closes the task as `closed_elsewhere`. That does not count as an answer.

Planned calls fall between 10:00 and 21:00 Cairo time. The rules are pure functions in `packages/domain/src/call-queue.ts`.

## Leading the team

- **Team** shows per person: customers' orders they have, due now, late callbacks, needs a decision, the order they are on now, and today's calls (Cairo day). A caller sees only their own line.
- **Move customers:** everything, a number, or until the work is even; from one person, from the free ones, or chosen rows. The result is shown first. If any of those customers was answered or taken meanwhile, nothing moves. A customer who is being called stays. Tries and planned times go along.
- **Late callbacks:** a promised call that is more than 15 minutes late.
- **Calling rules** (who may change settings): how many unanswered calls, and after how many hours customers nobody touched go back to everyone. The second is **off until chosen**. A customer with a planned call, a recent call, an open screen or a waiting decision stays with their caller.

## Rules the system keeps

- An answer to an order that has moved on is refused; the order stays as it is.
- The same answer sent twice (a lost connection) is saved once: each call has a request id. The order's step carries it too, so if the server stopped halfway, sending it again completes the record.
- What a caller typed survives a refresh of that browser tab. Signing out clears it.
- A cancellation that stopped before its stock was free is not reported as done. The retry frees it, and a job every 10 minutes looks for such orders of the last two days.
- Notes, a customer's other orders and their own words are shown only with `customers:read`.
- While a colleague has the customer open, nobody else can save a result.
- Every cancellation in the console needs a reason from one fixed list; "Other" needs a note.
- Automatic WhatsApp requests go only to validated orders that nobody has taken and that have no planned call.
- When a person leaves the team, or gets a role that may not change orders, their open customers go back to everyone.
- Calls are never changed or deleted by the app.
- Each call is on the order's timeline with who, when, how it ended and when the next one is.

## Access

| Action | Permission |
| --- | --- |
| See the queue and earlier calls | `orders:read` |
| Take, give back, record a call, send a request | `orders:write` |
| Move customers to someone else, see the whole team | also `users:write` or `orders:approve_cancel` (Supervisor) |
| Calling rules | `settings:write` |
| Report (reasons, calls per person) | `reports:read` |

## API

`GET /v1/confirmations/queue`, `GET /v1/confirmations/callers`, `GET /v1/confirmations/:taskId/calls`, `POST /v1/confirmations/next`, `POST /v1/confirmations/:taskId/assign`, `POST /v1/confirmations/:taskId/calls`, `GET /v1/confirmations/team`, `POST /v1/confirmations/move`, `GET` and `PUT /v1/confirmations/rules`. Details in `packages/contracts/src/openapi.ts`.

## Database

Migration `20270102000100_call_queue.sql`: new columns only, one trigger on `orders`, one unique index for request ids. It also closes open tasks of orders that were already decided. No order or payment is changed.

Migration `20270108000100_call_centre.sql`: two indexes, and the function that gives a leaver's customers back now waits its turn. No data changes. Undo: `drop index if exists cod_attempts_actor_day_idx, cod_tasks_answered_idx;` The function may stay.

## Known limits

- If the server stops halfway and nobody sends the answer again, the order is right but that call is missing from the history.
- A customer whose caller did nothing for a day goes to someone else, with all their orders, when they have another free order.
- The problem opened by "wants a change" is closed by a person, also when the order is confirmed or cancelled later.
- A customer's WhatsApp reply has no request id, and applies to their oldest open task.
- An order that needs a change cannot have its items edited while its stock is reserved.
- The same "wants a change" sent several times in the same instant can open the problem twice.
- "Over a day old" is fixed at 24 hours; there is no setting for it.
- The table scrolls sideways on a phone; "Next customer" is the way to work there.
