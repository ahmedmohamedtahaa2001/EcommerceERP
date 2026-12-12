# Prompts for Claude in Chrome: Shopify app and instant updates

Two prompts to paste into Claude in Chrome (the browser extension). Run
**Prompt A first**, then **Prompt B**. Prompt B needs this update deployed
(the "Instant updates" card on the super-admin store page).

Neither prompt changes store data. The sync stays the main path; instant
updates only make Shopify changes arrive in seconds instead of within the hour.

---

## Prompt A: give the SATURN app every permission

```
You are helping me set up the Shopify app that SATURN (my order system) uses
to read my store je-x-store.myshopify.com. Goal: the app must have EVERY Admin
API access scope, not a subset. Do not change any product, order, customer or
store setting. Only change the app's configuration.

1. Open https://dev.shopify.com/dashboard and go to Apps. Open the app SATURN
   uses (the one installed on je-x-store.myshopify.com; if unsure, list the
   apps and ask me which one before continuing).
   If there is no such app, STOP and tell me; do not create one.

2. Go to Versions -> Create version.
   - Keep App URL and redirect URLs as they are.
   - Webhooks API version: 2026-01.
   - Access scopes: select EVERY Admin API scope offered (every read_* and every
     write_* in the list). If the form takes a comma-separated text field
     instead of checkboxes, open the scope list page of the docs
     (https://shopify.dev/docs/api/usage/access-scopes) and enter all
     authenticated Admin API scopes from it. Make sure at least these are in:
     read_products, write_products, read_inventory, write_inventory,
     read_locations, read_orders, write_orders, read_order_edits,
     write_order_edits, read_customers, write_customers, read_fulfillments,
     write_fulfillments, read_merchant_managed_fulfillment_orders,
     write_merchant_managed_fulfillment_orders, read_shipping, read_returns,
     read_draft_orders, read_price_rules, read_discounts, read_reports.
   - Release the version.

3. Settings -> API access requests (or "Access requests"):
   - Request "Protected customer data": level 1 AND level 2, all fields
     (name, email, phone, address). Reason: "Order operations, delivery and
     cash-on-delivery confirmation for our own store."
   - Request "Read all orders" (read_all_orders). Same reason.
   These may need Shopify's approval; just submit them and tell me.

4. Open the store admin: https://admin.shopify.com/store/je-x-store/settings/apps
   Open the SATURN app. If Shopify asks to approve new permissions / update the
   app, approve it. Copy the list of granted scopes it shows.

5. Report back: the version name, how many scopes were granted, any scope that
   could not be selected or was refused, and the status of the access
   requests. Never paste the client secret into the chat.
```

---

## Prompt B: turn on instant updates (optional)

```
Goal: make Shopify notify SATURN instantly when a product, stock level, order
or customer is created or changed. This is optional and only speeds things up;
SATURN's hourly sync stays the main path. Do not change store data.

1. Open https://ecommerceerp-production.up.railway.app and sign in as the
   platform super admin (I will type the password myself if asked).
2. Go to the platform area (Stores and accounts) and open the store linked to
   je-x-store.myshopify.com.
3. Find the card "Instant updates from Shopify (optional)" and press
   "Turn on instant updates". Wait for the green "Instant updates are on"
   message. The card should list these topics:
   PRODUCTS_CREATE, PRODUCTS_UPDATE, PRODUCTS_DELETE, INVENTORY_LEVELS_UPDATE,
   ORDERS_UPDATED, CUSTOMERS_CREATE, CUSTOMERS_UPDATE.
   If it says "Partly done" or shows an error, copy the exact message and stop.
   (A missing-permission error means Prompt A wasn't completed.)
4. Test it: in the Shopify admin, open any product and look only, do not save.
   Then tell me which topics the card shows. Do NOT create or edit products to
   test unless I say so.
5. To turn it off later: same card, "Turn off instant updates".
```

Why the button and not Settings -> Notifications -> Webhooks in the Shopify
admin: SATURN registers the subscriptions through its own app, so Shopify signs
them with the app secret SATURN already has. Webhooks added by hand in the
admin are signed with a different key that SATURN's super-admin form doesn't
collect.
