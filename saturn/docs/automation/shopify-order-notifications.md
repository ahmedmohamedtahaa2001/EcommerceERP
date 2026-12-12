# Shopify Order Notifications (n8n)

**File:** `n8n-workflows/1. Shopify Order Automation YT.json` (workflow name: *Operix – Shopify Order Notifications*)
**Trigger:** Shopify `orders/create`
**Status:** inactive draft. Import it into n8n, set it up, test it, then activate.

This workflow uses only SATURN. There's no Slack, Gmail, Google Sheets or separate database:
- **Customers** get **WhatsApp**, sent by SATURN through the business's WhatsApp Cloud connection (SMS fallback).
- **The team** gets **SATURN alerts** (`/v1/alerts`).

## What it does

| # | Step | Result |
|---|------|--------|
| 1 | Waits 45 s, then finds the order in SATURN (`GET /v1/orders?externalOrderId=<shopify id>`) | Every message is linked to the real ERP order |
| 2 | Order not in SATURN | **Critical alert** `SHOPIFY_IMPORT_MISSING` so someone fixes the import (usually a missing SKU) |
| 3 | **Paid online** | WhatsApp `confirmed`: "تم تأكيد طلبك #1001" |
| 4 | **Cash on delivery** (pending + COD gateway) | WhatsApp `received`: "استلمنا طلبك #1001 بقيمة EGP 500. هنتواصل معاك قريب لتأكيده قبل الشحن." |
| 5 | Paid or COD | **Info alert** `NEW_ORDER` for the team |
| 6 | Paid or COD, for each SKU | Checks SATURN available-to-promise. **Warning alert** `LOW_STOCK` when it's ≤ `LOW_STOCK_THRESHOLD` (default 5) |
| 7 | No phone on the order | **Warning alert** `CUSTOMER_PHONE_MISSING` |
| 8 | Any other payment state (pending card, authorized, voided…) | **Critical alert** `PAYMENT_ISSUE`: "do not ship until payment is confirmed" |

**No duplicates:**
- SATURN sends at most one WhatsApp per order and template.
- Alerts carry a `dedupeKey` (Shopify order id, or SKU for low stock). A repeat within 24 h is ignored.
- Retries and Shopify re-sends don't spam customers or the team.

## What it does not do

- **It doesn't create orders.** SATURN imports each order from its own signed Shopify webhook (`/v1/webhooks/shopify/{tenantId}/orders`).
- **It doesn't validate orders or reserve stock.** Validation needs a warehouse and is an ops decision. The COD **"reply 1 to confirm / 2 to cancel"** WhatsApp is still sent from SATURN's **Confirmations** queue after validation (`/v1/confirmations/...`). The `received` message only tells the customer to expect that.

## SATURN changes that came with this workflow

| Change | Files |
|---|---|
| `POST /v1/alerts` raises a team alert (kind, severity info/warning/critical, message, dedupeKey, source). `GET /v1/alerts` lists open alerts (`?view=all` for all). `POST /v1/alerts/:id/acknowledge` acknowledges one. All are audited. | `apps/api/src/contexts/customers/crm/service.ts`, `apps/api/src/contexts/analytics/kpis/routes.ts`, `packages/contracts/src/openapi.ts` |
| Migration that adds `alerts.dedupe_key`, `alerts.source` and indexes | `supabase/migrations/20261121000200_alert_dedupe_key.sql` |
| `/v1/notifications` WhatsApp **really sends now**. The stub is replaced by the org's messenger (WhatsApp Cloud, then Twilio SMS, simulated if neither is connected). A failed send no longer counts as "already sent", so a retry goes through. | `apps/api/src/contexts/automation/notifications/service.ts`, `apps/api/src/wiring.ts` |
| New `received` template (Arabic + English); optional `locale` per message | `apps/api/src/contexts/automation/notifications/{templates,service,routes}.ts` |
| **Alerts page** in the web app (Operations → Alerts) | `apps/web/src/pages/alerts/*`, `apps/web/src/lib/api/alerts.ts`, router, nav, i18n |
| `GET /v1/orders?externalOrderId=` filter | `apps/api/src/contexts/sales/orders/{routes,service,pg-store}.ts` |

Tests: `apps/api/tests/alerts.test.ts` (new) and `apps/api/tests/notifications.test.ts` (retry after failure, per-message language).

## Setup

1. **Migrate:** `pnpm db:migrate:operix`.
2. **SATURN API key** with `orders:read`, `orders:write` and `inventory:read`. In n8n, create a **Header Auth** credential named *SATURN API key (x-api-key)*: header `x-api-key`, value is the key.
3. **WhatsApp:** connect WhatsApp Cloud (optionally Twilio SMS) in SATURN Settings → Connections. Until you do, messages are only *simulated*.
4. **n8n env:** `SATURN_URL`, and `LOW_STOCK_THRESHOLD` (optional). Re-select the Shopify credential on the trigger.
5. **Test** with one paid and one COD order on a dev store. Check the WhatsApp messages and `GET /v1/alerts`. Then activate.

## Where the team sees alerts

SATURN web app → **Operations → Alerts** (`/alerts`, needs `orders:read`).
- Open alerts are shown newest first, colour-coded by severity, and the list refreshes every 30 s.
- Anyone with `orders:write` can **Acknowledge** one alert or all of them.
- The **All** tab keeps the history.

## Message language

Each WhatsApp message uses the customer's Shopify `customer_locale`: Arabic for `ar`, English for `en`/`en-US`. Any other locale falls back to the tenant default (Arabic). `/v1/notifications` takes an optional `locale` for this.

## Business value

- **Fewer COD refusals.** The customer hears from the store on WhatsApp seconds after ordering and knows a confirmation is coming.
- **Imports don't fail silently.** An order that didn't reach SATURN raises a critical alert instead of being found days later.
- **No shipping unpaid orders.** Payment problems are flagged before fulfilment.
- **Restocking before you sell out.** Low-stock alerts use reserved-aware ERP numbers, and Low Stock → PO Draft picks up from there.
- **One system.** Customer messages, team alerts and the audit trail all live in SATURN, under RBAC.
