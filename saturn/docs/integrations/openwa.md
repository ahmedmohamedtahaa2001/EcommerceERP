# OpenWA: a self-hosted WhatsApp gateway

For whoever runs the server. OpenWA is the second way SATURN can send WhatsApp messages; the first is Meta's official Cloud API.

**Nothing here was run against a real gateway.** It was written from OpenWA's source and documents (v0.43.1, read on 2027-01-02) and tested with an imitation of it in memory. Try it with a spare number before a shop depends on it.

## 1. What it is, and the risk

[OpenWA](https://github.com/rmyndharis/OpenWA) (MIT licence) is a program you host. It links to a phone like WhatsApp Web does and offers an HTTP API. It is not from Meta. Its own README says:

- "There is always a non-zero risk of account restriction or ban."
- "Never connect your primary personal or business number": use a dedicated number "you can afford to lose".
- For large commercial messaging, or where legal compliance matters, "treat OpenWA as **not approved**" and use the official Cloud API.
- "Keep a fallback" for messages that money depends on.

What this means for a shop:

| | OpenWA | Meta Cloud API |
| --- | --- | --- |
| Approved templates, 24-hour rule | None | Yes |
| Buttons and lists | No. SATURN writes numbered choices | Yes |
| If the number is banned | Nobody at OpenWA can undo it | Meta's process |
| First message to a new customer | May never arrive although OpenWA said it was sent | Reported as failed |
| Some accounts | Can't be linked at all: WhatsApp asks for a passkey | Not affected |

OpenWA checks no consent. SATURN's own rules for marketing messages stay in force.

## 2. Hosting

- **Image:** `ghcr.io/rmyndharis/openwa:0.43.1`. Always name an exact version, never `latest`: there were 15 releases in 16 days. SATURN refuses versions older than 0.42.0, because they answered "sent" for messages WhatsApp had refused.
- **One copy only.** Two copies with the same login can get the number logged out or banned.
- **Volume at `/app/data`.** It holds the WhatsApp login, the messages and the keys. Without it every restart needs a new scan.
- **Memory:** 2 GB for the default engine (`whatsapp-web.js`, a hidden browser). A light session needs 300 to 500 MB, a busy one can pass 3 GB. The `baileys` engine needs 30 to 80 MB but is easier for WhatsApp to recognise.
- **Stop time:** allow 90 seconds, so that the login is saved properly.
- **Port 2785**, plain HTTP.
- **Nothing on the volume is encrypted.** Who can read it can use the WhatsApp account. Limit who has access.

### Settings of the OpenWA container

| Variable | Value | Why |
| --- | --- | --- |
| `NODE_ENV` | `production` | |
| `API_MASTER_KEY` | 32 or more random characters | Administrator key. Only for setting up; never put it in SATURN |
| `API_KEY_PEPPER` | 32 or more random characters | Protects stored keys. Changing it later makes every key invalid |
| `ENGINE_TYPE` | `whatsapp-web.js` | Lower ban risk |
| `AUTO_START_SESSIONS` | `true` | Otherwise WhatsApp stays off after every restart |
| `RESOLVE_LID_TO_PHONE` | `true` | WhatsApp hides some phone numbers. Without this SATURN can't tell which customer wrote |
| `SERVE_DASHBOARD` | `false` | SATURN shows the code and the state. Set it to `true` only on a closed network |
| `WEBHOOK_MEDIA_INLINE_MAX_BYTES` | `0` | Customers' files then stay out of the webhooks. SATURN throws them away there and asks for a file when somebody opens it |
| `MESSAGE_RETENTION_DAYS` | e.g. `30` | Otherwise customers' messages stay there for ever |
| `SEND_PACING_MIN_GAP_MS` | empty, or below `2000` | SATURN keeps its messages 2 seconds apart, per server. With a longer gap here, OpenWA would refuse them |
| `SEND_PACING_ENABLED` | your decision, see below | |
| `SSRF_ALLOWED_HOSTS` | only on a private network, see section 3 | |
| `TRUSTED_PROXIES` | the proxy's address, only if the key is limited by IP | |

Leave `ALLOW_DEV_API_KEY`, `ENABLE_SWAGGER` and the `docker-proxy` profile off, and don't install plugins.

**Daily limits (`SEND_PACING_ENABLED=true`).** They lower the ban risk and are strict. The defaults allow 20 messages on the first day, growing to 1,000, and only 5 to 100 **new conversations** a day. A shop that confirms every new order writes to new people all day, so it meets the second limit quickly. SATURN then treats the account as blocked for now and waits an hour before it tries again. Set `SEND_PACING_COLD_DAILY_CAP` to what the shop really needs, and raise it slowly with a new number.

## 3. Connecting the two servers

Two directions must work: SATURN calls OpenWA, and OpenWA calls SATURN's webhook.

**A. Over the internet (https).** Put a proxy with a certificate in front of OpenWA. In SATURN enter `https://wa.example.com`, without `/api` at the end; no other setting is needed. Let the proxy accept only SATURN's server if you can: whoever has a key can send as the shop.

**B. Private network** (for example both in one Railway project). Safer, as OpenWA has no public address. Both programs block private addresses by default, so each needs a permission:

| Where | Variable | Example |
| --- | --- | --- |
| SATURN | `OPENWA_INTERNAL_ORIGINS` | `http://openwa.railway.internal:2785` (several: separate with commas) |
| OpenWA | `SSRF_ALLOWED_HOSTS` | `saturn.railway.internal`, only if the webhook also uses the private address |

SATURN's entry must match exactly: scheme, name and port. Every business on this SATURN server may then enter that address, but still needs its own key and session. Simplest is private from SATURN to OpenWA, and SATURN's public https address for the webhook; then OpenWA needs no exception.

SATURN checks the address before every request and never follows a redirect, so enter the final address.

## 4. Setting up a number

Replace the words in capitals. Run this from a place that reaches OpenWA. Commands with keys stay in your shell's history, so clear it afterwards.

```bash
OPENWA=https://wa.example.com
ADMIN=YOUR_API_MASTER_KEY

# 1. A session. Keep the "id" from the answer, not the name.
curl -s -X POST "$OPENWA/api/sessions" -H "X-API-Key: $ADMIN" -H "Content-Type: application/json" \
  -d '{"name":"my-shop"}'

# 2. A key for SATURN that can do nothing but use this session. It is shown once.
curl -s -X POST "$OPENWA/api/auth/api-keys" -H "X-API-Key: $ADMIN" -H "Content-Type: application/json" \
  -d '{"name":"saturn-my-shop","role":"operator","allowedSessions":["SESSION_ID"]}'
```

3. In SATURN, open Connections → OpenWA and enter the address, the session ID, the key from step 2 and a webhook secret (16 to 255 characters). Save. SATURN shows the webhook address.
4. Tell OpenWA to report to SATURN, with the same secret:

```bash
curl -s -X POST "$OPENWA/api/sessions/SESSION_ID/webhooks" -H "X-API-Key: $ADMIN" -H "Content-Type: application/json" \
  -d '{"url":"https://YOUR_SATURN/v1/webhooks/connections/CONNECTION_ID",
       "secret":"THE_WEBHOOK_SECRET", "retryCount":5,
       "events":["message.received","message.ack","message.failed","session.status","session.authenticated","session.disconnected","session.restriction"]}'
```

`message.received` and `message.ack` are the least; without them SATURN warns that nothing comes back. Don't add `session.qr`: SATURN fetches the code itself. A webhook without a secret is not signed, and SATURN ignores it.

5. **Link the phone:** start the session in SATURN and scan the code with WhatsApp → Linked devices → Link a device. A code lasts a short time, then a new one appears.
6. Send a message to your own second number, answer it, and check that both arrive.

If the phone asks for a passkey, this account can't be linked. No setting changes that.

## 5. Day to day

| What SATURN shows | What it means | What to do |
| --- | --- | --- |
| Ready | The phone is linked | – |
| Connecting | Starting, or the connection broke. OpenWA tries again by itself | Wait some minutes |
| Needs login | The phone was unlinked, or WhatsApp wants something | Scan the code again |
| Stopped | Switched off, or it gave up | Start it in SATURN |
| Blocked | WhatsApp restricted the number | Look in WhatsApp on the phone. Stop sending |
| Wrong settings | Key, session ID, address or version | The message says which |
| No answer | The OpenWA server is down or not reachable | Look at the server |

**When the phone is logged out** nothing is sent or received. Order questions wait and are tried again; automations give up after some hours, and a person's message in the Inbox fails at once. What customers write meanwhile is on the phone; it may not reach SATURN.

**An unclear answer.** If OpenWA does not say whether a message went out, SATURN does not send it again, and a person has to look in the chat. Only SATURN's shared queue, which no module uses yet, asks again with the same key; OpenWA promises for 24 hours, and only for the same API key, not to send it twice.

**Write to customers from SATURN's Inbox, not on the phone.** SATURN does not see what is typed there, and could take the customer's "2" for the answer to an order question.

**Missed webhooks.** With `retryCount` 5, OpenWA tries a delivery five times and then drops it. SATURN can also read OpenWA's stored messages to find what was missed: at most the newest 2,000 in each direction, and the audit trail says when there were more.

## 6. Limits

- OpenWA accepts 10 requests a second, 100 a minute and 1,000 an hour, for each route and **each client address**. All shops on one SATURN server share one address. Raise `RATE_LIMIT_MEDIUM_LIMIT` and `RATE_LIMIT_LONG_LIMIT` when several shops use one OpenWA. This is not a sending limit, and raising it does not make fast sending safe.
- Text up to 4,096 characters, words under a picture up to 1,024. OpenWA fetches pictures itself, so their address must be public.
- Files customers send open in SATURN up to 16 MB.
- Not read by SATURN: groups, channels, status posts, reactions, and later edits or deletions of a message.

## 7. Backups and updates

- **Backup:** stop the container, copy the whole `/app/data` volume, start it again. Store the copy encrypted: it contains the login. Never run the copy beside the original.
- **Update:** read "Upgrade notes" in OpenWA's changelog for every version in between, make a backup, change the version, start, and repeat step 6 of section 4. An update changes the database, so going back means restoring the backup.
- **Stop using it:** unlink the device on the phone, revoke the key (`POST /api/auth/api-keys/KEY_ID/revoke`), delete the volume.

## For developers

The adapter is `apps/api/src/contexts/integration/whatsapp/openwa/`: `address.ts` (which addresses may be called), `errors.ts` (what each refusal means), `read.ts` (webhooks and stored messages), `adapter.ts`. Tests use the imitation in `apps/api/tests/helpers/fake-openwa.ts`. When you raise the version, compare these four files with OpenWA's source again; above all the texts of 409 and 503 answers, because OpenWA gives no code for some of them.
