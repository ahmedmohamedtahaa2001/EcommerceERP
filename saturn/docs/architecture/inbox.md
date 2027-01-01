# The Inbox: customers' conversations

Module `apps/api/src/contexts/support/conversations` (support context). Screen:
**Customers → Inbox** (`/inbox`).

## 1. What it is responsible for

- Every WhatsApp message a customer sends, and every WhatsApp or SMS message
  SATURN sends to a customer, in one thread per phone number.
- Who waits for an answer, who takes care of it, and whether it is done.
- Sending a person's answer, and the truth about what became of it.

It does **not** decide anything about orders, calls, parcels, stock or money. It
shows orders and leads to their pages.

## 2. Who owns what

| Data | Owner | The inbox |
| --- | --- | --- |
| Conversations, their messages, notes, who waits | **this module** | – |
| Did the provider take, deliver, show it | `integration/connections` (`message_deliveries`) | reads it each time; keeps no copy |
| Was a message read by a question or flow | `integration/connections` (`inbound_messages`) | is told the result |
| Customers, other phones, refusals | customers | finds the customer by number; never makes or changes one |
| Orders | sales | reads the last ones to show them |
| Tickets | `support/inbox` | makes one through its service, and sends a ticket's reply |
| Flows | automation | starts them by event; takes "hand over" from them |
| Templates and their state | `integration/connections` | reads the last list from Meta |

Shipments, returns, stock, payments and the call centre are **not** joined
directly: an inbox has no business changing them. They are one click away
through the order.

## 3. Life of a conversation

One conversation per business and contact (`contact_key`: the phone in
international form, or `wa:<id>` when WhatsApp gives no number). It is never
made twice; the database makes sure.

```
        customer's message nobody else read, or a hand-over
   (quiet) ───────────────────────────────► waiting ──┐
      ▲                                        │      │ the answer fails later
      └── answer taken by WhatsApp, "no answer needed", closed ◄──┘
```

- **waiting** = there is a message for a person (`handled = 'needs_person'`)
  after the last thing that settled it. It is worked out again inside each
  change, never set by hand.
- An answer settles only what its writer had seen (`settles`). A message that
  came in meanwhile keeps waiting.
- Only an answer WhatsApp **took** settles. One that failed, also hours later,
  does not.
- A person's answer that got lost, or perhaps did, **waits by itself** (`unsent_since`),
  whatever else was answered or closed before: until somebody sends it again,
  answers after having seen it, or marks the chat as done. Delivered after all,
  nobody waits. An offer that may not go out is no such answer.
- **closed** opens again by itself when the customer writes something for a person.
- **unread** = such messages nobody in the team has seen. Seen means: it reached
  the end of the screen while somebody looked.

A customer's message: `reading` → `flow`, `confirmation` or `opt_out` when one
of them read it, otherwise `needs_person`. Left in `reading` for 10 minutes (the
server stopped), it goes to a person.

A message of ours: `sending` → `accepted` → (Meta's word) sent, delivered, read,
failed; or `failed`; or `uncertain`. Left in `sending` for 5 minutes, it is
`uncertain`: perhaps sent, so nothing sends it again by itself.

## 4. Sending

1. The row is written and committed as `sending`, with the screen's own request
   id. The same request id again returns the same row and sends nothing.
2. WhatsApp is asked once. SMS is never used instead.
3. The answer is written. If that fails, step 3 of the job below says "uncertain".

Refused before anything is sent: no WhatsApp connected; more than 24 hours since
the customer's last message and no approved template; a colleague answered after
what this person had on the screen (they may send all the same); no number.

The screen keeps the draft and its request id per conversation (`pages/inbox/drafts.ts`),
also when another one is opened while it is being sent. Without a connection it
fails at once; nothing is sent later by itself.

**A ticket's reply** goes only to a number the customer has today (an extra number that is another customer's main one is not), and shows what
waits in the chat, which it then answers. "I answered another way" only writes it down.

**Try again** makes a new message that points to the failed one, once. For an
`uncertain` one the person must first say that it did not arrive.

Offers (`MARKETING` templates) go through the marketing gate: not to who refused,
and within the limit per customer.

## 5. Tables (migration `20270112000100_conversations.sql`)

- `conversations`, extended: contact, customer, assigned person, status, waiting,
  unread. Rows from before (without `contact_key`) are not shown.
- `conversation_messages`: the thread. `seq` orders it. Unique per business: the
  provider's number, the request id, and the message a retry belongs to.
- `ticket_messages.conversation_message_id`: the sent form of a ticket's reply.
- `inbound_messages.reader`: who read a customer's message, so that a copy is not given to a person again.

People can add their own notes and answers; everything else is written by the
server. Nobody signed in can change or delete a message.

## 6. API

Signed-in people only, reading too: a key made to read customers must not
suddenly read what they write.

`customers:read`:

| | |
| --- | --- |
| `GET /v1/conversations` | `view` all, waiting, unread, mine, unassigned, closed; `search`; `cursor`, `limit` |
| `GET /v1/conversations/counts` | |
| `GET /v1/conversations/people`, `/templates` | who can take one; templates that can be sent |
| `GET /v1/conversations/:id` | with customer, orders, tickets, what may be sent |
| `GET /v1/conversations/:id/messages?before=` | newest 50, older by `before` |
| `GET /v1/conversations/:id/messages/:messageId/file` | a customer's picture, voice or file, fetched from Meta |

`customers:write`:

| | |
| --- | --- |
| `POST /v1/conversations/open` | by customer, order or phone |
| `POST …/messages` | `requestId`, `text` or `template` + `params`, `seen`, `anyway` |
| `POST …/messages/:messageId/retry` | `requestId`, `notArrived` |
| `POST …/notes`, `/read`, `/settle`, `/status`, `/assign`, `/customer`, `/ticket` | |

Refusals carry a code: `not-connected`, `window-closed`, `answered-meanwhile`,
`may-have-arrived`, `already-retried`, `template-not-ready`, `no-number`,
`people-only`, `may-not-answer`, `phones-hidden`.

## 7. Events and automation

| Event | When | Payload |
| --- | --- | --- |
| `conversation.waiting` | somebody starts to wait | `channel`, `why` message, handed_over or answer_failed (starts no flow) |
| `conversation.answered` | WhatsApp took a person's answer | `channel` |
| `conversation.message_failed` | a person's answer did not get through | `channel` |
| `conversation.status_changed` | closed, opened | `from`, `to` |
| `conversation.assigned` | somebody has it | `userId` |

`order_id` is set only when the customer has exactly one order that is not over.
Without one, no flow starts: flows work on an order.

- Start **"Customer waits for an answer"** (`customer_waiting`); not when a flow
  caused it. Nothing is sent when the customer no longer waits.
- Step **"Give the chat to a person"** (`hand_over`), exits `handed_over`,
  `not_handed_over` (`no_conversation`). Once per step of a run.

Read by the inbox: Meta's webhook, through `ThreadPort` in
`integration/connections/threads.ts`. Integration does not know this module.

## 8. Rights

| Who | May |
| --- | --- |
| `customers:read` | read conversations |
| `customers:write` | answer, also from a ticket, note, take, settle, close, link, make a ticket |
| without full phones | sees numbers hidden, also inside messages, names and shared contacts, and no file names; cannot search or open by number, nor open customers' files (a picture can show a number) |

Each change is in the audit trail, never with the words. Row rules keep
businesses apart.

## 9. When something goes wrong

| What | Then |
| --- | --- |
| Meta brings a message twice | one row |
| Writing the message down fails | order answers are still read; Meta is asked to bring it again |
| The server stops while reading | goes to a person after 10 minutes |
| The server stops while sending | `uncertain` after 5 minutes; a person looks in WhatsApp |
| WhatsApp refuses | `failed` with Meta's reason, "Try again" |
| Meta reports the failure later | the customer waits again |
| An automatic message is out but can't be written into the thread | it stays sent; only the thread lacks it |
| Two people answer | the second is told first |
| WhatsApp is not connected | the text stays in the box; nothing says "sent" |

Look at: **Integration health** (job `conversations-sweep`), then

```sql
select status, error_code, count(*) from conversation_messages
 where organization_id = '…' and direction = 'out' and created_at > now() - interval '1 day' group by 1, 2;
```

## 10. How long it is kept

Nothing is cleaned until the owner chooses a period (Automations → message
rules). Then the words and files of older messages are emptied, except in
conversations that still wait. The record that there was a message stays.

## 11. Limits

WhatsApp only. One thread per customer's number, also when the business uses
several numbers of its own. No files are sent. Messages from before the release,
or written in the WhatsApp app itself, are not there. An answer given in the Inbox
does not mark the customer's ticket as answered. Numbers written in words, or other
countries' numbers without a plus, are not recognised and stay visible. Not tried with real
WhatsApp.
