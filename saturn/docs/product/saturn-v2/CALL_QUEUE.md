# Call queue: specification

Order → assignment → call → outcome → follow-up → confirmed or cancelled → order timeline.

It extends the Confirmations module that SATURN already had (`sales/confirmations`, tables `cod_tasks` and `cod_attempts`). There is no second queue.

## How it works

1. A validated cash-on-delivery order has one open task.
2. **Next customer** hands out the one waiting longest that is due and not taken. Two people pressing together get two customers.
3. The person calls and records how it ended:

| Result | Order | Task |
| --- | --- | --- |
| Confirmed | `confirmed` (only from `validated`) | Closed |
| Cancelled, with a reason | `cancelled`, stock freed | Closed |
| Wants a change, with a note | Stays, with one open problem on Exceptions | "Needs a decision" |
| No answer, busy, switched off | Stays | Next call planned; after 6 unanswered calls "Needs a decision" |
| Call back later, with a time | Stays | Next call at that time |
| Wrong number | Stays | "Needs a decision" |

4. If the order is decided elsewhere (order page, Shopify, bulk action), the database closes the task as `closed_elsewhere`. That does not count as an answer.

Planned calls fall between 10:00 and 21:00 Cairo time. The rules are pure functions in `packages/domain/src/call-queue.ts`.

## Rules the system keeps

- An answer to an order that has moved on is refused; the order stays as it is.
- The same answer sent twice (a lost connection) is saved once: each call has a request id.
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
| Move a customer to someone else | also `users:write` |
| Report (reasons, calls per person) | `reports:read` |

## API

`GET /v1/confirmations/queue`, `GET /v1/confirmations/callers`, `GET /v1/confirmations/:taskId/calls`, `POST /v1/confirmations/next`, `POST /v1/confirmations/:taskId/assign`, `POST /v1/confirmations/:taskId/calls`. Details in `packages/contracts/src/openapi.ts`.

## Database

Migration `20270102000100_call_queue.sql`: new columns only, one trigger on `orders`, one unique index for request ids. It also closes open tasks of orders that were already decided. No order or payment is changed.

## Known limits

- If the server stops between changing the order and saving the call, the order is right but that call is missing from the history, and trying again says "already answered".
- The problem opened by "wants a change" is closed by a person, also when the order is confirmed or cancelled later.
- A customer's WhatsApp reply has no request id, and applies to their oldest open task.
- An order that needs a change cannot have its items edited while its stock is reserved.
- The same "wants a change" sent several times in the same instant can open the problem twice.
- "Over a day old" is fixed at 24 hours; there is no setting for it.
- The table scrolls sideways on a phone; "Next customer" is the way to work there.
