# Shopify Abandoned-Cart Recovery (WhatsApp)

> **SATURN now does this by itself.** Automations → Abandoned carts has the switch, the times, a trial and the results; the server's own `abandoned-carts` job runs it every 15 minutes. It is off until the owner switches it on, and `POST /v1/cart-recovery/run` is refused (409 `cart-recovery-off`) until then. n8n is not needed. The page below describes the older way and is kept for who still runs that workflow. What no longer holds: a reminder falls back to SMS (it goes by WhatsApp only), and a failed one is repeated on the next run (it waits longer each time, five tries at most; one without a clear answer waits for a person).

**Workflow:** `n8n-workflows/2. Shopify Abandoned Cart Recovery.json` (*Operix – Shopify Abandoned Cart Recovery*)
**Engine:** SATURN `/v1/cart-recovery/*`
**Status:** inactive draft. Set it up, dry-run it, then activate.

## The problem

Customers fill a cart and leave without ordering. Shopify only chases them by **email**, and in Egypt and the Gulf few people open email. WhatsApp reaches them where they are, so far more carts are recovered.

## What it does

Every 15 minutes, n8n calls `POST /v1/cart-recovery/run`. SATURN then:

1. **Pulls abandoned checkouts** from the Shopify Admin GraphQL API (`abandonedCheckouts`, last 7 days) over the store connection it already has. Unlike the YouTube version, there's no PHP middleman.
2. **Stores each cart once** in `cart_recoveries`, with customer, phone (normalized like order phones), items, total and Shopify's recovery link.
3. **Skips carts it must not message:**
   - the customer unsubscribed in Shopify (`opted_out`)
   - the customer has a "no" for WhatsApp marketing in SATURN's consent ledger (`opted_out`)
   - no phone (`no_phone`) or no recovery link (`no_link`)
   - abandoned more than 72 h before it was first seen (`too_old`). This stops a backlog blast on the first run.
4. **Sends WhatsApp reminders** using the approved **marketing template**:
   - reminder 1 **1 hour** after abandonment
   - reminder 2 **24 hours** after the first
   - then stop (`expired`)
5. **Marks carts recovered** when Shopify reports the checkout completed, or when the same phone places an order in SATURN after abandoning. Nobody gets a reminder after they've bought.

n8n reports to the team through **SATURN → Alerts**:

| Alert | When |
|---|---|
| `CART_RECOVERY_SEND_FAILED` (warning) | Some reminders failed. They're retried on the next run. At most one alert per hour. |
| `CART_RECOVERY_RUN_FAILED` (critical) | The run itself failed, e.g. Shopify is disconnected or the token lacks `read_orders` |
| `CART_RECOVERY_SUMMARY` (info, 09:00 Cairo) | "X carts, Y messaged, Z recovered = EGP N won back" |

**Safe to repeat:**
- Each reminder is claimed with a conditional update before sending, so overlapping or retried runs never message a customer twice.
- A failed send is released and retried on the next run.

## SATURN pieces

| Piece | File |
|---|---|
| `cart_recoveries` table + RLS (read `orders:read`, write `orders:update`) | `supabase/migrations/20261121000300_cart_recoveries.sql` |
| Service: sync, consent/opt-out checks, schedule, claim-and-send, recovered matching, stats | `apps/api/src/cart-recovery/service.ts` |
| Shopify source (Admin GraphQL `2025-10`, validated against Shopify's schema) | `apps/api/src/cart-recovery/shopify-source.ts` |
| Routes: `POST /v1/cart-recovery/run`, `GET /v1/cart-recovery?status=`, `GET /v1/cart-recovery/stats?days=` | `apps/api/src/cart-recovery/routes.ts` |
| WhatsApp connection setting `cart_recovery_template`; messenger can pick a template per message | `apps/api/src/connections/{providers,messaging}.ts` |
| Tests | `apps/api/tests/cart-recovery.test.ts` |

## Setup

1. **Migrate:** `pnpm db:migrate:operix`.
2. **Shopify:** the Admin API connection needs the **`read_orders`** scope (abandoned checkouts are part of orders).
3. **WhatsApp template:** in Meta Business Manager, create a **Marketing** template with 3 body variables and get it approved. Example:
   > أهلاً {{1}} 👋 لسه سلتك مستنياك: {{2}}. كمّل طلبك من هنا: {{3}}

   Then in SATURN, go to **Settings → Connections → WhatsApp** and enter the template name under *Abandoned-cart template name*. Without an approved template, Meta rejects messages to customers who haven't written to you in the last 24 h. SATURN then falls back to SMS if Twilio is connected.
4. **n8n:** create a Header Auth credential *SATURN API key (x-api-key)* using a key with `orders:read` and `orders:write`. Set `SATURN_URL` too.
5. **Dry run first:** set `CART_RECOVERY_DRY_RUN=true` and activate. Carts are fetched and classified, but nothing is sent. Check `GET /v1/cart-recovery`, then set it to `false`.

Optional settings: `CART_RECOVERY_FIRST_DELAY_MINUTES` (60), `CART_RECOVERY_FOLLOW_UP_HOURS` (24), `CART_RECOVERY_MAX_SENDS` (2, max 3).

## Consent

Messages go to **everyone except people who opted out**, either in Shopify or in the SATURN consent ledger. Meta's policy says marketing messages need opt-in, so a WhatsApp opt-in checkbox at checkout is recommended. Each send is a paid marketing conversation.

## Business value

- **Revenue that's otherwise lost.** Abandoned carts are often most of all checkouts, and a WhatsApp nudge with a one-tap link back to the checkout wins back a share of them.
- **Measured, not guessed.** The daily summary and `/v1/cart-recovery/stats` show carts, messages sent, recovered orders and recovered value, all tied to real SATURN orders.
- **Respectful by default.** Opt-outs are honoured, no customer gets more than two messages, and nobody who already bought is messaged.
- **One system.** Shopify data, WhatsApp sending, consent and reporting all run through SATURN, audited, under RBAC and RLS.

## Not done yet

- There's no web page for the cart list or funnel yet. The data is available at `GET /v1/cart-recovery` and `/stats`.
- When a customer replies "stop", the opt-out isn't written to the consent ledger automatically yet.
- SATURN's existing Shopify order backfill and product sync pin Admin API `2025-01`, which Shopify no longer offers. They should move to `2025-10`.
