# WhatsApp messaging: one way to send, two providers

Modules say **what** to tell a customer. The business's settings say **who**
carries it: Meta's official **Cloud API**, or **OpenWA**, a gateway the business
hosts itself. No module knows which.

```
 flows · confirmations · carts · recipes · Inbox · notices      new modules
        (each keeps its own queue and retries)                       │
                     │                                       MessageOutbox.enqueue
                     │                                               │ job "message-outbox", every minute
                     └───────────────►  OrgMessenger.send  ◄─────────┘
                                   offers gate · SMS when refused · thread · log
                                                │
                                       WhatsAppGateway   owner's choice + vault
                                                │
                                   compose()  what this provider can carry
                                  ┌─────────────┴─────────────┐
                             metaAdapter                 openWaAdapter       (WhatsAppAdapter)
                                  │                           │
                          graph.facebook.com            your OpenWA server
                                  └─────────────┬─────────────┘
              webhook → signature → integration_inbox (stored, answered 200)
                                                │ InboxWorker; OpenWA also: job "whatsapp-health" fetches what was missed
                                          adapter.read → ProviderNews
                                                │
                                        WhatsAppInbound   reports · stop · typed choice · flow · confirmation · person
```

Code: `apps/api/src/contexts/integration/whatsapp/`.

| File | Does |
| --- | --- |
| `types.ts`, `errors.ts` | The port `WhatsAppAdapter`, capabilities, and what a failure means |
| `compose.ts` | Checks a message and gives it the form the provider can carry |
| `gateway.ts` | Which provider, with which account |
| `meta/`, `openwa/` | The two adapters |
| `outbox.ts` | The shared queue |
| `inbound.ts` | What comes back, the same for both |
| `typed-choices.ts` | Buttons for a provider that has none |
| `monitor.ts` | How each connection stands; fetching what was missed |
| `routes.ts` | `/v1/whatsapp/*`, `/v1/messages/outbox` (owner only) |

`connections/messaging.ts` (`OrgMessenger`) stays the one way to send.

## The two providers are not equal

| | Meta Cloud API | OpenWA |
| --- | --- | --- |
| Official | Yes | No. WhatsApp can block the number |
| Access | Access token, phone number ID | Address, session ID, API key; a phone linked by scanning |
| First message, or after 24 hours | Approved template only | Plain words |
| Buttons, lists | Yes | Numbered lines; the typed number is read as the button |
| Text / words under a file | 4,096 / 1,024 | the same |
| Repeating an unclear send | Never: Meta has no way to name a request | Safe for a day with the same `Idempotency-Key` |
| An unclear send is settled by | its report, which carries our key (`biz_opaque_callback_data`) | repeating it |
| Webhooks | Brought again for up to 7 days | Given up after seconds, so SATURN also looks by itself |
| Webhook signature | `X-Hub-Signature-256`, app secret | `X-OpenWA-Signature`, webhook secret |
| Breaks when | token, payment, quality, template | phone logged out, server down |
| Cost | Meta's prices | Your server |

`Capabilities` in `types.ts` holds this as data. A module that must know asks
`messenger.whatsapp(tenantId)` **what it can do**, never who it is.

## Rules

1. **The owner's choice counts.** Stored in `tenant_settings`, key
   `messages.whatsapp_provider`. No choice: whichever is connected, Meta first
   (as before). A chosen provider that is gone sends nothing: the other one is
   another number. Nothing switches by itself.
2. **Four kinds of failure** (`errors.ts`): `temporary` (not taken, try later),
   `refused` (this message, never), `account` (nobody's message, until someone
   repairs it), `uncertain` (may have arrived). Only `account` marks the connection.
3. **Uncertain is never repeated**, except by the outbox, under the same key, on
   the very same connection, where the provider promises not to send twice.
   Not for offers.
4. **What can't be sent is refused with a code:** a text that is too long or empty, a
   bad number, a file kind the provider can't carry. Older habits stay: words beside
   buttons or a picture are cut at 1,024, and a picture sent with buttons is left out.
5. **Reading twice changes nothing.** A delivery is stored once by its key, a
   message is taken once by its number, a report never moves a status backwards.
6. **Typed words change an order only when it is clear what they answer:** SATURN
   asked about this order, before the customer wrote, and no person wrote to them in
   between (or they quote our question). On OpenWA a number counts only for the one
   open numbered question, for 72 hours. Everything else goes to a person, except a bare
   "no" about an order nobody asked about: that is a note, and the order is still asked.
7. **One sender, one after another.** All sends through an OpenWA number keep 2
   seconds apart, whoever asks (`OrgMessenger.turn`, per server). When the last look
   found the gateway down, automatic messages wait and don't try.
8. **Another number's webhooks are left out** (`metadata.phone_number_id`, `sessionId`).

## Sending from a new module

```ts
await outbox.enqueue(orgId, {
  key: `shipped:${orderId}`,           // asked twice, sent once
  source: "orders", orderId,
  message: { to: phone, body: text, purpose: "transactional",
             templateParams: [name, number], templateConfigKey: "shipped_template" },
}, client);                             // your open transaction: no change, no message
await outbox.withdraw(orgId, `shipped:${orderId}`, client);   // no longer true
```

`queued → sending → accepted | failed | uncertain | expired | withdrawn`.
Temporary failures: after 1, 5, 15 and 60 minutes, then `failed`. Account
failures and "not connected": every hour until `expiresAt` (a day), without
using up a try. "Accepted" is not "delivered": that is in `message_deliveries`.

Nothing in SATURN uses the outbox yet; the existing modules keep their queues on
purpose, as their state is part of their business.

## Adding a provider

Its fields in `connections/providers.ts`; an adapter; a line in
`whatsAppAdapters` (`gateway.ts`); its id in `WHATSAPP_PROVIDERS` and in the alert
`whatsapp_down`; an inbox handler in `wiring.ts`; words in the console.

## Data (migration `20270113000100`)

`message_outbox`, `message_choices` (new), `provider_connections.live_*` and
`caught_up_to`, `message_deliveries.provider`, and `whatsapp` allowed in
`integration_inbox`. Members can't read a queued message's words or number. A
stored webhook is emptied once it is read. Queued messages are deleted 30 days
after they ended, or emptied earlier by the sending rules.

Customers' messages have their own inbox worker, and at most five deliveries of
one business are taken at a time, so no flood holds up orders.

**Releasing:** migrate first, then the program: without the new tables the alert
checks and delivery reports of the new program fail. The next migration's name must
be later than `20270113000100`, whatever the calendar says: a fresh database runs them by name.

**Going back:** a program from before this one throws stored
WhatsApp webhooks away. Connect WhatsApp only after every server runs the new
program. The steps are in
`docs/releases/rollback/20270113000100_whatsapp_providers.sql`.

## Known limits

- A webhook that failed and is tried again can be read after a later one.
- The 2 seconds between OpenWA messages are kept per server: two servers running
  during a release each keep their own.
- **What staff type on the phone itself, SATURN does not know.** The customer's answer to
  it can then be read as the answer to an open question. Answer from the Inbox.
- After a broken OpenWA connection is repaired, automatic messages can wait up to 10
  minutes for the next look; "Check now" looks at once.
- An outage is known from the last look (every 10 minutes). Until then up to three
  order questions per pass can end as "unclear" and go to a person.
- A webhook that waits while its connection is switched off is dropped.
- 500 order questions through OpenWA take over half an hour.
- A queue key is remembered for 30 days after its message ended.
- After a long break at most 2,000 missed messages in each direction are fetched;
  if there were more, the audit trail says so (`whatsapp.messages_missed`).
- Every business on the server may enter an address from `OPENWA_INTERNAL_ORIGINS`.
- The address is checked just before the call, and the name is looked up again by
  the call itself.

## Security

Secrets are encrypted in the vault and shown never again. The OpenWA address is
checked before every call: public https only, or an origin the server's operator
listed in `OPENWA_INTERNAL_ORIGINS`; redirects are not followed. Changing the address
needs the API key again. The QR code is never stored, and who saw it is on record. Every change is in the audit trail.

| Threat (STRIDE) | Answer |
| --- | --- |
| Someone pretends to be the provider | Signature over the raw body, compared in constant time; no secret, no reading |
| The same webhook again, or another number's | Stored once by its key, a message taken once; other numbers left out |
| Nobody knows who did it | Audit entries for connecting, choosing, starting, stopping, viewing the code |
| A key or a customer's words leak | Vault; redacted errors; new address needs the key again; payload emptied once read |
| A flood | Connection looked up before the body is read, size and part limits, own worker, five per business at a time |
| Someone does more than they may | `settings:write` on every route; RLS; the database refuses members a queued message's words |
| SATURN is made to call inside its own network | Address check on each call, no redirects |

## What was checked

With local databases and imitations of both providers. **Never with a real
number, token or gateway.** See [setup for Meta](../integrations/whatsapp-cloud.md),
[setup for OpenWA](../integrations/openwa.md).
