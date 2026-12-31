# Sync reliability: what may be repeated, and what SATURN may claim

How SATURN keeps its data and Shopify's, Bosta's and WhatsApp's in step when
answers are lost, lists are long, or messages never come. The sync order and
the rules for people's edits are in the root `CLAUDE.md`.

## Three rules

1. **No answer is not a "no" and not a "yes".** Before anything is sent again,
   the provider is asked whether it already happened.
2. **A part is never taken for the whole.** A list is read to its end, or
   nothing is decided from it.
3. **Unknown is said, not guessed.** Unknown is never shown as 0 or as "done".

## Where each record's story is kept

One list for people: Integration Health, "Records that are not in step"
(`GET /v1/integrations/health/items`, `integration/health/items.ts`). It
reads the place each story already has; nothing is copied.

| What | Kept in | Tried again |
| --- | --- | --- |
| Customer, cost, stock line, product a sync could not bring over | `sync_item_problems` (failures only; closed ones 30 days) | Every sync |
| Order that did not enter | `shopify_order_imports`, status `failed` | Hourly, 10 times, then a person |
| Order state Shopify did not take | `shopify_order_imports.push_error` | With the next sync where the store accepts changes (`SHOPIFY_WRITE_SHOPS`); elsewhere a person sends it again |
| A person's edit | `shopify_pending_writes` | With backoff, then a person |
| Webhook | `integration_inbox` | With backoff, then a person |
| Parcel at Bosta | `shipment_requests` | Never by itself: a person looks first |
| Shipment told to Shopify, answer missing | `shopify_shipping_attempts` | Shopify is asked at the next sync |

`itemProblem` (`integration/sync/item-problems.ts`) says whether trying again
can help: `temporary`, `data` (stays until somebody corrects the record) or
`unclear` (it may have arrived). A database error keeps only the rule's name,
because its text can hold a phone or an email.

## What makes a repeat safe, per provider

| Call | Safe because |
| --- | --- |
| Shopify stock | Idempotency key, and the number we expect to find |
| Shopify shipping | The attempt is written down first. Later: are those parts closed there? Then counted once; if not, it is sent |
| Shopify order edit | All lines are read first. An order whose items here may be cut (`lines_partial`) sends no item edit |
| Bosta parcel | Our own reference, looked up at Bosta |
| WhatsApp | Nothing: an unclear message waits for a person |

The providers share no operation, so there is no common "provider" class. It
would hide the difference that decides whether a repeat is safe.

## Webhooks

`receive → verify → integration_inbox → worker → processed, retried or dead`.
Shopify removes a subscription by itself after failed deliveries. Every six
hours `webhook-watch` compares what Shopify has with what SATURN asked for
(`shopify_webhook_watch`). It only looks. A platform admin puts lost ones back
on the store's page; `SHOPIFY_WEBHOOK_REPAIR=1` lets the job do it, `WEBHOOK_WATCH_DISABLED=1` stops the looking. Orders that
only the hourly sync brought, although all webhooks were there, are counted.

## How far back orders go

Shopify gives the last 60 days only, silently, unless the app also has
`read_all_orders`. `history-coverage.ts` gives one of four answers:
`complete`, `limited_60_days`, `in_progress`, `unknown`. Only the scope proves
`complete`. When it is granted, the next sync walks back again.

A sync step that stopped at its limit is marked `partial` and read on next.

## Orders deleted in Shopify

No change arrives for a deleted order. Open orders are asked for by id about
once a day (`checkPresence`). A missing one opens the problem
`SHOPIFY_ORDER_GONE`; nothing is cancelled. Orders Shopify may be hiding (over
58 days without `read_all_orders`) are not asked about, and when most are
missing nothing is marked: then the link is wrong, not the orders. An order this
store never had (`seen_in_shop`) says nothing either: it may be from a store
linked before.

## Two people, one order

The edit windows send what the person saw. If items or address changed since,
the API answers 409 `order-changed-meanwhile`. API clients may leave `seen` out.

## Deposits

Setting `payments.shopify_deposits`, off. When on, `payments.amount_minor` is
what the courier must collect (total less `prepaid_minor`). It is always worked
out from Shopify's figures (`finance/payments/split-due.ts`), never added up,
under the order's lock. Reserved, refunded, voided, other currency, figures
that disagree or are missing: nothing changes, and SATURN refuses to make the
parcel. Money that arrives after the parcel changes no amount: a person is
asked (`PAID_AFTER_PARCEL`).

## Provider versions

| Provider | Version | Ends | Set in |
| --- | --- | --- | --- |
| Shopify Admin API | 2026-07 | 2027-07-16 | `integrations/shopify/admin-api.ts` |
| Meta Graph API | v25.0 | 2028-07-29 | `connections/meta-api.ts` |

Health and the templates card warn 60 days before. The version of the Shopify
webhooks themselves is set in the app at Shopify.
