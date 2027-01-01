# Events and automation

How a change in one part of SATURN leads to work in another. This is shared
infrastructure: a new module joins by writing its events and offering its
actions. It does not build its own triggers, queues or history.

In the code: `packages/contracts/src/domain-events.ts` (the contract of every
event), `packages/contracts/src/flows.ts` (starts and steps),
migration `20270110000100_domain_events.sql` (who writes them),
`apps/api/src/infrastructure/events/event-log.ts` (reading),
`apps/api/src/contexts/automation/flows/` (orchestration),
`apps/api/src/operations/flow-ports.ts` (the actions of other domains).

## 1. Overview

```
 a person, the store, the courier, a background job
        |
        v
 domain service  ->  its own tables
                        |  database trigger, same transaction
                        v
                  outbox_events            one log, one row per fact
                        |  EventLog.accept: checked against the contract, once
                        |  sound: open      not sound: refused + dead letter
                        v
        automation: which live flows wait for this?  (starts.ts, runner.ts)
                        |  one run per flow and fact
                        v
                  flow_runs, flow_run_steps   waits, retries, what was done
                        |  typed port (ports.ts, built in operations/flow-ports.ts)
                        v
                  domain service             its own rules, rights and audit
```

Before, automations read the tables of other domains every minute, each start
with its own query. Changes that had no table row of their own could start
nothing, and nobody could see why a flow did not start.

Kept on purpose: no message broker, no second queue and no general workflow
language. The log is a Postgres table because the change and its event must be
saved together. The pg-boss worker in `infrastructure/events/worker.ts` is not
started.

## 2. Who owns what

| Part | Owns | Does not do |
| --- | --- | --- |
| sales | orders, confirmation calls, problems (exceptions) | – |
| fulfillment | parcels, asking the courier, returns, refund requests | says nothing about money received |
| finance | payments, cash on delivery, settlements | – |
| support | tickets, conversations | – |
| customers | profile, consent, opting out | – |
| integration | channels, messages, store and courier | – |
| automation | flows: when, in which order, under which conditions, waiting, retries, history | no business rules; flows change other domains only through their services (older exceptions: section 12) |
| infrastructure | the event log, delivery, background jobs, correlation | knows no business |

Automation does not import sales, fulfillment, finance or support. It declares
what it needs in `ports.ts`; `operations/flow-ports.ts` connects that to their
services. So there is no circle: sales may use automation, not the other way.

Automation still **reads** orders, payments and parcels when it checks
conditions and fills words into a message. It reads today's value at that
moment, never a copy from the event.

## 3. The event

One row of `outbox_events`:

| Column | Meaning |
| --- | --- |
| `id`, `event_type`, `event_version` | which fact, and which shape its payload has |
| `organization_id` | the business. Row security applies |
| `producer`, `aggregate_type`, `aggregate_id` | the domain that wrote it, and the thing it is about |
| `order_id` | the order it belongs to, if any. Flows work on orders |
| `source_id` | the domain's own row that proves it. Unique with the type: written twice, it is one event |
| `occurred_at`, `created_at` | when it happened, and when it was written here |
| `correlation_id` | the same for everything that followed from one beginning |
| `causation_id` | the run that caused it. Empty: no automation did |
| `quiet` | why it is no news. On record, starts nothing |
| `published_at`, `refused` | read and sound; or why not |

**Payloads** hold ids, states and codes. Never names, phones, texts or amounts.
Who needs those asks the domain that owns them.

**Versions.** A new optional key needs no new version. Anything else does: add
the new shape beside the old one and keep both for at least a day, as long as an
old event can still start something.

**Quiet reasons:** `implied` (a step passed over on the way), `linked_by_hand`
(a parcel that was there already), `repeated` (the courier said the same again),
`historical` (an old problem), `opened_by_automation`, `withdrawn` (the cash was
taken back).

## 4. Event catalogue

| Event | From | About | Payload | Means | Starts a flow as |
| --- | --- | --- | --- | --- | --- |
| `order.created` | sales | order | channel | An order exists in SATURN, from any channel. | `order_created` |
| `order.status_changed` | sales | order | from?, to | The order moved to another state. Quiet when the step was only passed over. | `order_status` |
| `order.edited` | sales | order | what | A person changed the address or the items. | `order_edited` |
| `call_task.created` | sales | call_task | status | The order waits for a confirmation. | `call_opened` |
| `call_task.assigned` | sales | call_task | userId | Somebody has this customer to call. | `call_assigned` |
| `call_task.released` | sales | call_task | none | A customer who was somebody's to call is nobody's now. | `call_released` |
| `call_task.status_changed` | sales | call_task | from?, to | It went from messages to a person, was settled, or was opened again. | on record |
| `call.recorded` | sales | call_task | channel, outcome, followUp? | One try to reach the customer and how it ended. followUp: another was promised. | `call_result` |
| `shipment.request_changed` | fulfillment | shipment_request | from?, to | What became of asking the courier for a parcel. "unknown": it may exist. | on record |
| `shipment.created` | fulfillment | shipment | carrier | SATURN knows a parcel. Quiet when a person linked one that was there. | `shipment_created` |
| `shipment.status_changed` | fulfillment | shipment | from?, to | The courier reported a state. Quiet when it only said the same again. Says nothing about money. | `shipment_status` |
| `return.requested` | fulfillment | return | reason | A customer's return was written down. | `return_requested` |
| `return.refused_parcel_received` | fulfillment | return | reason | A parcel refused at the door is back in the warehouse. | on record |
| `return.status_changed` | fulfillment | return | from?, to, kind, outcomes? | The return moved on. With the results of the inspection once there are some. It is neither a refund nor stock. | `return_status` |
| `refund.status_changed` | fulfillment | refund | from?, to | A refund was asked for or approved. No state says the money was paid back. | `refund_status` |
| `payment.status_changed` | finance | payment | method, from?, to | The payment's own state changed. | `payment_partial` |
| `payment.collected` | finance | payment | method | Cash on delivery is in, by the payment itself. Quiet when it was taken back. | `payment_collected` |
| `problem.opened` | sales | problem | reason | Something about an order needs a person. Quiet when an automation opened it, or it is old. | `problem_opened` |
| `problem.resolved` | sales | problem | reason | It is dealt with. | on record |
| `exception.overdue` | sales | problem | id | A problem is past its time. An older event: it holds the whole record. | on record |
| `ticket.opened` | support | ticket | type, priority | A customer's question or complaint was written down. | `ticket_opened` |
| `ticket.status_changed` | support | ticket | type, from?, to | The ticket moved on. | `ticket_status` |
| `conversation.waiting` | support | conversation | channel, why | A customer waits for a person's answer. | `customer_waiting` |
| `conversation.answered` | support | conversation | channel | WhatsApp took a person's answer. | – |
| `conversation.message_failed` | support | conversation | channel | A person's answer did not reach the customer. | – |
| `conversation.status_changed` | support | conversation | from, to | Closed, or opened again. | – |
| `conversation.assigned` | support | conversation | userId | Somebody takes care of it. | – |
| `customer.message_read` | integration | message | channel, readBy? | A customer's message was read. readBy is empty when it answered nothing we asked. | on record |
| `customer.consent_changed` | customers | customer | channel, purpose, granted | What the customer allows, for a channel and a purpose. | on record |
| `customer.opted_out` | customers | customer | source | This number wants no more offers. | on record |
| `product.created` | catalog | product | id | A product was added here. An older event: it holds the whole record. | on record |
| `product.deleted` | catalog | product | id | A product was deleted here. | on record |

Starts without an event: `order_waiting` (an order stayed in a state for a time;
it is the absence of an event) and `manual` (a person presses the button).

States that do not exist, so there is no event for them: a return that was
rejected, a payment that failed or was reconciled, a refund that was paid out.
SATURN does not record them today, and no other state is used in their place.

## 5. What automation can ask for

Each answers with what happened or with a reason in code. A reason goes to its
own way out of the step; it is not an error and is not tried again.

| Step | Domain | Checked there | Asked twice |
| --- | --- | --- | --- |
| `set_status` | sales | allowed moves of an order, holds. Cancelling goes the same way as for a person | already there: nothing |
| `open_call` | sales | the order waits for an answer, is paid on delivery and no cancellation is open | the open task is used |
| `assign` | sales | the person may call and is active | stays with who has it |
| `issue`, `note`, `tag` | sales | the order exists | `issue`: one open problem per run and step |
| `ship` | fulfillment | everything the "ship" button checks | the order's own request key. Never repeated when the result is not known |
| `request_refund` | fulfillment | section 6 | one refund per return |
| `open_ticket` | support | the order exists | one ticket per run and step |
| `hand_over` | support | the customer has a conversation | one hand-over per run and step |
| `message`, `ask`, `upsell` | integration | opted out, limits, hours, channel | written down before sending. Never repeated when the result is not known |
| `notify_team` | integration | a team channel exists | as above |

Actions of automation are in the audit log with the system as actor.

## 6. Money

- A parcel or order state never counts as money. "Delivered" says nothing about cash.
- `payment.collected` comes only from the payment itself, which the courier's statement sets.
- `request_refund` asks for a refund only when there is nothing to judge: the
  return is fully inspected and every unit sellable, it is a customer's return
  and not an exchange or a parcel refused at the door, the order had no
  discount or tax, nothing was refunded before, and the whole order is paid. (After
  a part payment the customer may have paid for exactly what they kept.) Otherwise it says why and a person decides.
- It always waits for the approval of a person, who must not be the one who
  inspected the return. No step approves, pays or refunds.
- An automation asks once for a return, and not where a refund exists. A person cannot
  ask while one waits; after an approved one they may ask for the rest, never for more
  than the order was worth in all.
- A refund that waits already lowers the profit shown, as it did when people asked.
- A flow that a person starts by hand can't contain it, or they could approve
  what they asked for themselves.

## 7. Life of a run

`pending` → `running` → `waiting` (time, answer, calling hours, retry) → `completed`, `failed` or `cancelled`.
"Needs a person" is a failed run that nobody has dealt with.

1. Within seconds of a change, and every minute as a net, the runner opens new
   events and starts one run per flow and fact (`unique (flow_id, source_id)`).
2. A run is claimed by one server. It carries the correlation id of its event,
   and everything it does carries the run as its cause.
3. Before a message goes out, the runner checks that the news is still true.
4. A cancelled order ends its runs. A run ends after 35 days at the latest.

Flows can't wake each other for ever: starts marked `notByAutomation` ignore what
a run caused, problems opened by flows are quiet, and an order starts a limited
number of runs of one flow in a day.

## 8. When something goes wrong

| What | What happens |
| --- | --- |
| The change fails or is rolled back | There is no event |
| The server stops before reading | The event waits in its table |
| The server stops during a step | After ten minutes the run ends as "cut off" and a person decides. Nothing is repeated by itself |
| The server stops during a wait | The next one goes on when the time comes |
| Two servers at once | Rows are locked; each event and run is taken once |
| The same event twice | One row, one run |
| A late event | Judged by when it happened. Older than 24 hours: starts nothing |
| An event in an unknown shape or version | `refused`, in the dead letters (**Integration health**), starts nothing. After the program learned to read it: **Try again** there |
| The provider says "try later" | Tried again with growing pauses, a limited number of times |
| No answer from the provider | It may have happened. Never repeated by itself; a person says what happened |
| A domain says no | The step's other way out, with the reason |

Reading is at least once, and every action is safe to ask for again or is never
asked for again without a person.

## 9. Rights

| Who | May |
| --- | --- |
| `orders:read` | see events and runs. Message texts and events of customers need `customers:read`, events of refunds `refunds:read` |
| `orders:write` | start a flow by hand, stop, retry and settle runs. Flows that ship or assign need those rights too |
| `settings:write` | make, change and publish flows |
| nobody signed in | write an event of a domain, or change or delete one |

Runs act as the system, inside one business, through the same services as people.

## 10. Finding out why

**Automations → What happened** lists every event. **Why?** shows each flow that
waits for it, with its run or the reason it did not start, and everything else
of the same story. The reasons are worked out by the same rules the runner uses
(`starts.ts`), when somebody asks.

The same by API: `GET /v1/events?q=<order number>` and `GET /v1/events/{id}`.

| Seen | Look at |
| --- | --- |
| No event at all | Was the change saved? Does the table have an `event_…` trigger? |
| "Waiting to be read" for minutes | The job `domain-events` on **Integration health** |
| "Not understood" | The dead letters; the reason names the key, never its value |
| "Nothing stands against it" and no run | The job `flows` |
| Run "cut off" or "no answer" | Open the run and say what happened |

In SQL, one story: `select * from outbox_events where correlation_id = '…' order by created_at`.

## 11. Joining with a new module

1. **Name the facts** in `domain-events.ts`: domain, aggregate, what is true
   when it is there, payload without personal data.
2. **Write them with the change:** a trigger on the table that calls
   `emit_domain_event(...)` (new migration). Use the row's id as `source_id`. If
   there is no row that proves it, call `emitDomainEvent(client, …)` inside the
   same transaction.
3. **To start flows:** add a start in `flows.ts` with its line in
   `TRIGGER_EVENTS`. Flow starts need no change in the
   runner, but messages to customers do: say in `stillNews` or `isNews` when this
   news is old. Set `notByAutomation` if a flow
   can cause the event itself.
4. **To be asked for something:** add a method to `ports.ts` that returns
   `ActionResult`, and connect it to the module's service in `flow-ports.ts`.
   The service checks its own rules, takes a key so that asking twice does it
   once, and writes the audit entry. Then add the step to `flows.ts` and `runner.ts`.
5. **Words** in `apps/web/.../flows/i18n.ts`, Arabic and English.

`tests/domain-events.test.ts` fails when the migration and the contract disagree,
`flows.test.ts` when words are missing, `context-map.test.ts` when automation
imports a domain it may not.

Another reader than automation reads the same log: `published_at` set, `quiet`
and `refused` empty, and its own record of what it has done by event id.

## 12. Limits

- Flows work on orders. Events without an order (a consent, a loose ticket) are on record but start nothing.
- **Older parts that still touch other domains' tables:** tag rules (`tag-rules.ts`) write `order_tags` and look for changes in the orders themselves; playbooks write ticket messages and order history; the runner clears read `inbound_messages` after 30 days and looks at `cod_tasks` to see whether a person is calling.
- The pg-boss worker and dispatcher (`infrastructure/events/worker.ts`, `packages/events`) are not started and are not part of this. They can be removed.
- `emit_domain_event` checks no membership: server code only, never offer it to a client.
- The call list holds only confirmations. A follow-up after a failed delivery is a support ticket.
- The reconciliation repair can set an order's state without a history entry; then there is no `order.status_changed`.
- The correlation id joins what one request, one delivery of a webhook or one run caused. Work that only waits for its turn (a sync, the next pass) begins its own story.
- The log is not cleaned up; how long to keep it is the owner's decision. It takes about 0.7 KB per event with its indexes.
- Measured on a local database: about 0.06 ms per event on the change itself, and the questions of the runner stay under 2 ms with 300,000 events.
