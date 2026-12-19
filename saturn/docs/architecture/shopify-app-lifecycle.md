# Shopify app lifecycle: install, uninstall, reinstall

How SATURN's link to a Shopify store starts, stops when the store owner removes
SATURN's app, and comes back. Read with `docs/shopify-connection.md` (how a
store is linked) and `CLAUDE.md` § Two-way sync.

Code: `apps/api/src/contexts/integration/integrations/shopify/app-lifecycle.ts`
(rules and the uninstall transaction), `routes.ts` (`POST
/v1/webhooks/shopify/:tenantId/app`), `webhook-registration.ts`
(`ensureUninstallWebhook`), `service.ts` (`saveConnection`,
`verifyLifecycleWebhook`). Migration `20261222000100_shopify_app_lifecycle.sql`.

## 1. Link states

One row per business in `shopify_connections`. Every sync step, token lookup,
webhook check and the queue of people's edits already require `active`, so the
state below is what decides whether SATURN talks to the store.

| State | `active` | `uninstalled_at` | What happens |
| --- | --- | --- | --- |
| Not linked | (no row) | — | Nothing syncs. Store webhooks get 404. |
| Linked (installed) | true | null | Full two-way sync, hourly and after changes. |
| Paused by the super admin | false | null | Nothing syncs; tokens kept. Re-save to resume. |
| **Uninstalled** | false | set | Nothing syncs; access tokens dropped; people's waiting edits held. The super admin re-saves the link after the app is reinstalled. |

`linked_at` is when the super admin last saved the link **with credentials
Shopify accepted**. Shopify only grants a token to an installed app, so the
app was installed at that moment.

## 2. Install

The platform super admin links a store (`/v1/platform/stores`, or saves the
link on an existing business). SATURN:

1. asks Shopify for a token with the app's client ID and secret (nothing is
   saved if Shopify refuses);
2. saves the link: `active = true`, `linked_at = now()`;
3. registers two webhooks in the store, both signed with the app's client
   secret: `orders/create` → `/v1/webhooks/shopify/<business>/orders` and
   `app/uninstalled` → `/v1/webhooks/shopify/<business>/app`. Instant updates
   (store-change webhooks) stay a separate, optional switch.

## 3. Uninstall (`app/uninstalled`)

Shopify sends `app/uninstalled` when the store owner removes the app, then
deletes the store's webhook subscriptions and revokes the app's tokens.

The endpoint:

1. checks the signature over the raw body with the app's client secret (or the
   store's webhook secret) and that `X-Shopify-Shop-Domain` is the linked
   store. This check also accepts a link that is already off, so a resend still
   gets 200 instead of Shopify retrying for two days. A bad signature → 401, no
   link → 404, any other topic on this address → 200 ignored;
2. in **one transaction, with the row locked** (`select … for update`):
   - decides with `uninstallDecision` (pure, unit-tested):
     - `stale`: `X-Shopify-Triggered-At` is before `linked_at`. This is a late
       or replayed delivery from an earlier install, so nothing changes (a
       store that was just reinstalled stays on);
     - `already-uninstalled`: the link is already off for an uninstall, so
       nothing changes;
     - `uninstall`: otherwise;
   - on `uninstall`: `active = false`, `uninstalled_at = triggered time (or
     now)`, and the cached access token and any legacy Admin token are set to
     null. The app's client ID and secret stay (sealed), because they verify
     resends and let the super admin re-link without retyping;
   - people's edits still waiting to go to Shopify (`shopify_pending_writes`,
     `status = 'pending'`) become `failed` with the note *"Not sent: the SATURN
     app was removed…"*. They stay open, so the pull never overwrites those local
     edits, and they are not sent by surprise later. A person can send them again
     from the Health screen after the store is linked again;
3. commits, and only then answers Shopify (200). It audits
   `shopify.app_uninstalled` (or `shopify.app_uninstalled_ignored`) as a
   system action, with the decision, the number of edits held, the trigger
   time and the delivery id;
4. on `uninstall`: drops this business's waiting and follow-up sync requests
   (`SyncScheduler.forget`) and tells the business's open consoles to refresh
   (they now show "App removed from Shopify").

**Never touched:** products, variants, orders, customers, stock and its
ledger, costs, shipments, history, audit log, settings, accounts.

### Work already in flight

| Work | What happens |
| --- | --- |
| A sync running at that moment | Finishes on its own. Its next Shopify call fails at once, because the token lookup needs an active link. No partial writes to SATURN beyond what any failed step leaves (each step is its own transaction). |
| A token renewal in flight | Its write is `… where active`, so it cannot store a token on a switched-off link (tested). |
| Waiting syncs (debounce timer, follow-up after a run) | Dropped (`forget`). |
| The hourly schedule | Skips the business (`syncableTenants` lists active links only). Bosta keeps syncing if it is linked. |
| Store-change webhooks already in the inbox | Done without work: the handler checks the link first. |
| Orders already in the inbox (`orders/create`) | Still imported: they are real orders placed before the uninstall, and importing uses only the stored webhook body. |
| New edits people make | Not queued (`queue_shopify_write` needs an active link). |
| New store webhooks | Refused with 404 (link not active). |

## 4. Reinstall

1. The store owner installs the app again in Shopify.
2. The super admin opens the business in the platform screen and saves the
   store link (the "active" box is ticked automatically after an uninstall).
   With an app link the client secret can stay blank, because the saved one is
   used.
3. `saveConnection` asks Shopify for a token. If Shopify refuses (app not
   installed yet), nothing changes and the link stays uninstalled.
4. On success, in the same update: `active = true`, `uninstalled_at = null`,
   `linked_at = now()`, and `products_full_at = null`, so the next sync lists
   every product and archives those deleted in Shopify meanwhile.
5. Both webhooks are registered again. Instant updates must be switched on
   again by the super admin if wanted (Shopify removed those subscriptions
   too).
6. The next sync catches up: orders and products are read since their last
   pull marks (by `updated_at`), stock by the three-way merge. Everything is
   matched by Shopify id, so no record is duplicated. Edits held at uninstall
   stay "failed" until a person sends them again.

A late copy of the old `app/uninstalled` delivery after this is `stale` and is
ignored. A real uninstall later (triggered after `linked_at`) works again.

## 5. Security and privacy

- Signature over the exact raw body, constant-time compare; the shop domain
  must be the linked one; another business's valid signature is refused.
- After uninstall SATURN holds no usable Shopify access token for the store.
  The app's client secret is the app's own credential, not the store's; it is
  kept sealed (`connections/vault`) and is removed when the super admin
  disconnects or deletes the business.
- The webhook body (shop name, email) is not stored; the audit entry holds
  only the decision, counts, the trigger time and the delivery id.
- Only the service context may change `active`, `uninstalled_at` and
  `linked_at`. The DB trigger `shopify_connections_guard` refuses members
  (tested).
- SATURN is a custom app linked by the super admin, not a public App Store
  app, so Shopify's mandatory GDPR webhooks (`customers/redact`,
  `shop/redact`, `customers/data_request`) do not apply. Business data stays
  after uninstall because the business still uses SATURN. Deleting it is the
  super admin's explicit "delete business" action.

## 6. Tests

| What | Where |
| --- | --- |
| Decision rule (fresh, duplicate, stale after re-link, no trigger time, paused link), trigger-time parsing | `tests/shopify-app-uninstall.test.ts` |
| Route: 200/duplicate/stale/401/404/other topic, audit, callback only on a real uninstall | same |
| Registration with `uri`, once, removal of only its own subscription, https only | same |
| Scheduler forgets waiting and follow-up requests, other businesses unaffected | same |
| Store-change handler: nothing done after an uninstall, targeted steps, product deletes under the lock, retries | `tests/shopify-store-change-handler.test.ts` |
| Product delete against Postgres: archive only when gone, per business, resend, uninstall | `tests/shopify-product-delete.integration.test.ts` |
| Order status pull: cancelled after dispatch opens one exception, order kept | `tests/shopify-order-status-flag.integration.test.ts` |
| Against Postgres: link off, tokens dropped, data kept, edits held, nothing syncable, no token, no new queued edits, order webhook refused; two duplicates at once (one acts); forged and cross-business signatures; other business untouched; token renewal in flight; reinstall (once, full listing, no duplicates), stale copy after reinstall, real uninstall after; refused re-link; member cannot change lifecycle columns | `tests/shopify-app-lifecycle.integration.test.ts` (`RUN_DB_TESTS=1`, local DB only) |

## 7. Live setup

The `app/uninstalled` subscription is registered when the super admin saves a
store link. For a store linked before this change, the super admin saves the
link once (no field needs changing). The platform screen then shows the webhook
as registered.

## 8. Deployment record (2026-12-19)

- Live database: before the migration, a read-only check found exactly one
  migration missing (this one). `20261222000100_shopify_app_lifecycle.sql`
  was then applied (1 applied, 43 already applied). After it: the je-x-store
  link was still active with its token, `linked_at` was filled in, and the
  guard trigger was updated.
- `main` fast-forwarded to `b48d6e127e` and pushed to `neworigin`. The new
  route answered about 45 s later (`POST /v1/webhooks/shopify/<random id>/app`
  → 404 "no Shopify store is connected", which the code before it did not
  have); `/healthz` 200.
- First sync on the new code: all steps ran; the only failures were the
  ones below.
- Found while checking: the orders step had failed on every sync since 15:00
  (a `SHOPIFY_CANCELLED_AFTER_DISPATCH` exception was inserted without
  `due_at`). Fixed in `b6bb707f2d`. The next sync (19:36) completed the orders
  step and opened that exception (due in 24 h).
- Remaining: Bosta answered 429 (rate limit) on recent runs. That is on
  Bosta's side and not part of this change.
- Not done live on purpose: a real uninstall or a forged-webhook call against
  the live store.
