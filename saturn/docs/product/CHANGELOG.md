# SATURN changelog

What changed, newest first, in plain words. Each entry says what was checked
and what was not.

---

## v1.8 (December 2026)

### The console adapts to each role
Owner decision: fixed in code per role, keeping SATURN's 8 roles. Everything is set in one file, `apps/web/src/lib/workspace/role-workspace.ts`. Permission checks still apply on top, and the API still decides what anyone may do.
- **Home page per role.** Owner and manager keep the business dashboard. Warehouse, warehouse supervisor, sales, finance, support and viewer get a work home: their daily screens as big tiles, then today's order panels if they can read orders.
- **Menu per role.** A "My work" section at the top of the menu holds the role's daily screens, in the role's order. Those pages move out of their usual sections, and everything else stays folded below.
- **Quick actions per role.**
  - The role's main action is a button in the top bar: "New order" for sales, "Pick & pack" for warehouse, "COD reconciliation" for finance, "Find customer" for support.
  - ⌘K lists the role's actions and pages first.
- **Floor layout for the warehouse role.** Bigger buttons and inputs (at least 44px), and roomier table rows with larger text, for tablets and phones. The compact-rows switch is hidden for this role.
- Unknown roles and the platform admin see today's console unchanged.
- Checked:
  - lint and typecheck;
  - 137 web unit tests, including 6 new ones: role config, menu building, quick-action permissions and work-home tiles.
- Not checked: signed-in screens in a browser for each role.

### No-access messages and safer order actions
- **"Not available to you" instead of an error.** When the server refuses data because of a missing permission (403), lists and panels show a calm message without a Retry button, instead of a red error whose Retry could never work.
- **Order page actions follow permissions.** Validate, status moves, cancel and start-return are hidden from people without `orders:write`; the server already refused them.
- **One status move at a time.** While a status change is being sent, the other move buttons are disabled.
- **The cancel note starts empty** after the cancel dialog is dismissed.
- Checked: lint, typecheck, 131 web unit tests. Not checked: in a browser.

## v1.7 (December 2026)

### Calmer, easier-to-read console, and interface fixes
Found by the UI architecture research (`docs/ui-architecture-research/`).

**Look and readability**
- **Calmer palette.** The background and greys now have a slight green tint, and the tinted fills (success, warning, error, info) are softer. Every grey used for text now passes WCAG AA (at least 4.5:1). Before, table headers and hint text were about 2.5:1. The green and gold brand colours are unchanged.
- **Table headers** are 12px and darker instead of 11px and pale.
- **Compact rows toggle** in the top bar. It tightens every table and is remembered on this device. It also applies inside dialogs and drawers.

**Fixes**
- **See-through colours work.** About 43 colour classes with a transparency level produced no CSS. These include the dimmed backgrounds behind dialogs and drawers, status-pill tints, the green focus rings (they were Tailwind's default blue), table stripes and hover, and the top bar background. Colours are now stored as RGB channels (`--flora-x-rgb`); the `--flora-x` names still work.
- **Danger buttons are red.** `Button` has three new variants: `danger`, `danger-outlined` and `danger-text`. They replace red added through `className`, which lost to the button's own green or grey. Used in the confirm dialog and on the product, platform store, users and locations pages.
- **Tabs work with the keyboard.**
  - Arrow keys move between tabs, reversed in Arabic, and Home and End jump to the ends.
  - Screen readers are told which panel belongs to which tab.
  - The tab list can be given a name of its own.
- **"Can't reach SATURN" instead of a sign-in loop.** If the server can't be reached at start-up (network down, or a deploy in progress), a signed-in person now sees a Retry screen. Before, they bounced between the login page and the console.
- **Lists keep their rows when a refresh fails.** If a background refresh fails, the rows stay on screen with a "couldn't refresh" note and a Retry link, instead of being replaced by an error box. This applies to orders and to `DataTable`.
- **Forms open fresh.** Several forms are now mounted only while open: add member, edit member, add account, new product, edit product and create store. A cancelled draft (including a typed password) no longer comes back, and the edit form no longer shows empty fields for a moment.
- **Dialogs.**
  - While a dialog is open, the page behind it is `inert`: no Tab focus, no clicks, and screen readers can't wander into it.
  - Toasts stay clickable.
  - The ⌘K / Ctrl+K palette now traps focus, closes on Esc, returns focus to where it was, and starts empty each time.
- **Sidebar.**
  - Folded sections stay in the page as hidden lists, so the section buttons point at a real list.
  - Links in the icon-only rail have names screen readers can read.
  - Esc closes the phone menu.
- **Offline notice** is announced by screen readers; it stays pinned to the top.
- **Dashboard:** people without access to orders no longer trigger a refused exceptions request, and no longer see the "Go to orders" button or the attention panel.
- The breadcrumb's screen-reader label is translated.

**Checked**
- Lint and typecheck.
- All web unit tests, including new tests for Tabs, stale rows, the Modal inert background and focus return, and the unreachable-server screen.
- A Tailwind build: every colour class with a transparency level now has a rule.
- A production Vite build.
- The login page in a real browser: palette, density attribute, and a 70% overlay computed as `rgba(29, 34, 31, 0.7)`.

**Not checked**
- Signed-in screens by eye, because there was no local API.
- Arabic arrow direction in a real browser.
- Screen-reader output.
- DB integration tests (no API code changed).

## v1.6 (December 2026)

### Missing SKUs are retried every hour — commit `1941bf4d88` (live)
- The hourly product sync re-reads from Shopify every product the previous
  run could not save, so a fixed problem shows up within the hour instead of
  waiting for the daily full listing.
- Pick batches, packing and courier settlement files find an order by
  Shopify's number with or without "#" (`1002`, `#1002`) and by its old
  `OP-` number.
- User guide updated (order numbers in pick batches).
- Checked: lint, typecheck, 786 unit tests. Not checked: DB integration
  tests (Docker down); the retry search against the live store.

### Order numbers and SKUs match Shopify — commit `6023610869` (live)
- **Order numbers:** orders imported from Shopify use Shopify's own number
  (`#1002`) instead of SATURN's (`OP-10012`). Orders created by hand keep
  `OP-` numbers. If a Shopify number is already taken in the business, the
  order keeps an `OP-` number.
- **Old numbers keep working:** migration `20261212000300_shopify_order_numbers.sql`
  (applied live) renamed existing imported orders and kept each old number in
  the new column `orders.previous_order_number`. Bosta matching, order search,
  the order filter and the public tracking page accept the old number, and
  `1002` or `#1002`. The "Shopify #…" label is hidden when it equals the order
  number.
- **SKUs:** the live product sync was failing whole products with
  `duplicate key … shopify_variant_links_variant_uq`, so none of their SKUs
  updated. Now:
  - each variant is saved on its own; one bad variant no longer drops the
    product;
  - a variant deleted and re-created in Shopify with the same SKU moves its
    link instead of failing;
  - two Shopify variants with one SKU are reported for that variant only
    ("give each variant its own SKU in Shopify");
  - a SKU renamed in Shopify onto a SKU another SATURN variant holds is
    reported, not forced;
  - SKUs that moved between variants finish on the next sync.
- New API field `channelOrderNumber` on order creation (contracts).
- Checked: lint, typecheck, 785 unit tests; migration applied live
  ("1 applied"). Not checked: DB integration tests; Orders page after deploy.

## v1.5 — commit `7190de8392` (live)

### Optional instant updates from Shopify
- New endpoint `POST /v1/webhooks/shopify/:tenantId/changes`. A signed
  Shopify change webhook (products, stock, orders, customers) starts a sync
  within seconds. The body is not used; each accepted one is audited as a
  system action. Unsigned or foreign requests are refused.
- The platform super admin turns it on or off per store (card "Instant updates
  from Shopify (optional)" on the store page). SATURN subscribes 7 topics
  through its own app: `PRODUCTS_CREATE`, `PRODUCTS_UPDATE`, `PRODUCTS_DELETE`,
  `INVENTORY_LEVELS_UPDATE`, `ORDERS_UPDATED`, `CUSTOMERS_CREATE`,
  `CUSTOMERS_UPDATE`. Disconnecting the store removes them. Off by default;
  the hourly and after-change sync stays the main path.
- New super-admin routes `GET`/`PUT /v1/platform/stores/:id/shopify/instant-updates`.
- The order webhook and the change webhook share one signature check.
- Shopify GraphQL validated against `2026-01` (uses `uri`, not the deprecated
  `callbackUrl`).
- Integrations page: an "Instant updates (optional)" note with the address.

### Shopify app with every permission
- `saturn/docs/prompts/claude-in-chrome-shopify.md`: two prompts for Claude in
  Chrome. Prompt A gives the SATURN app every Admin API scope and requests
  protected customer data and `read_all_orders`. Prompt B turns on instant
  updates. The write guard still refuses every Shopify change except a
  signed-in person's edits, whatever scopes the app has.

### Docs and version
- README §6: all-scopes advice and instant updates. `CLAUDE.md`: instant
  updates in the sync section. Version `v1.5` under the logo.
- Checked: lint, typecheck, 780 unit tests; live app shows v1.5 and the new
  endpoint answers. No database change.

## v1.4 — commits `edd3a2d655`, `dad3b32611`, `b3dfb7bcfd` (live)

### Shopify data matches (SKUs, items, address, date)
- SKUs with any printable characters are accepted; a duplicate SKU no longer
  drops a whole product; order-only placeholder variants merge into the real
  product.
- Order items use Shopify's current quantities; address and items of imported
  orders are refreshed from Shopify (governorate from province, then city).
- Orders show Shopify's number and the date and time they were placed.
- Migration `20261212000100_order_items_address_recheck.sql` (applied live).

### Two-way editing
- People can edit an order's address and items in SATURN; the edits go to
  Shopify (`orderUpdate`, `orderEdit*`) through the queue.
- Product sends that fail are queued and retried; every person's stock change
  at a Shopify location is sent, except shipping.
- Migration `20261212000200_two_way_edits.sql` (applied live).
- New routes `PUT /v1/orders/:id/address`, `PUT /v1/orders/:id/lines`.

### Domain-Driven Design foundation
- API split into 11 bounded contexts under `apps/api/src/contexts/`, with
  `context-map.ts` enforced by a test, and an ESLint rule keeping
  `packages/domain` and `packages/shared` pure. Guide:
  `saturn/docs/architecture/ddd.md`.
- `CLAUDE.md` rewritten (context, features, sync, folders, what to read,
  rules). Version `v1.4`.

---

## Still open
- Approve the new app permissions in Shopify (Prompt A), including
  `write_orders` and `write_order_edits` for order edits.
- Run the DB integration tests once Docker works.
- 16 Shopify orders could not be imported (not yet looked into).
