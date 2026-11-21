# 07 — Operix vs Bosla: gap analysis and enhancement plan (2026-11-19)

**Source:** `compatators/bosla.md` (the competitor review) and three research passes over `ops-hub/` (money, dashboard and shipping UX, COD confirmation). Every finding below was checked in code.

**Positioning (from bosla.md §11):** Bosla owns the *front* of the order (chat → order → confirmation). Operix owns the *back*: stock, warehouse, courier, cash and reconciliation. The plan takes Bosla's best front-of-order and money **views** and builds them on Operix's ops-grade data. It doesn't turn Operix into a chat tool.

## Where we stand, Bosla's 🟥 items

| Bosla feature (bosla.md §12) | Operix today | Gap type |
|---|---|---|
| "Orders → cash → real profit" money chain, each line tagged with its source | Delivery KPIs (expected / collected / gap), settlement import, daily reconciliation. **No chain, no profit.** | Screen + endpoint, plus cost data |
| "Courier owes you now" / "cash with riders" | No running balance. The COD amount isn't stored on shipments. | Data + endpoint |
| Monthly business costs + effective-dated product unit costs | **Nothing:** no unit cost on variants or order lines, no costs table | Schema + API + screen |
| Profit by product and by governorate; returns by governorate | Returns summary by reason and SKU only. No governorate grouping anywhere. | Endpoints + screen |
| "Needs you now" on the dashboard (oldest first) | Open exceptions only, newest first. Counts come from fetching full lists. | Endpoint + panel |
| Setup checklist "n of 9" | Signals exist (connections, locations, products, members) but are never combined | Endpoint + panel |
| WhatsApp confirmation with Confirm / Cancel | `cod_tasks` engine and Arabic reply parser exist but are **disconnected**: no queue, no UI, outcomes don't move the order | Wiring + screen (real delivery needs a WhatsApp provider) |
| Order-confirmations report | None | Endpoint + screen |
| "To ship" queue with days waiting and "Collect X" | The orders list can't filter by several statuses, has no time-in-status, no city | Later batch |
| Question-led report library | Only a daily report; CSV export without filters | Later batch |
| EasyOrders / Salla connectors, AI agent, inbox UI | Not built | Needs external accounts: deferred |

## Bugs found during the comparison (fixed in this batch)
1. **COD payments never become `collected`.** The only writer (`payments/cod-service.ts`) is never called, so every "COD collected" figure reads 0 (kpis, reports, delivery analytics, CRM, playbooks). Fix: matching a settlement line marks the order's COD payment collected.
2. **A confirmation outcome never moves the order.** `cod_tasks` resolves, but the order stays where it was. Fix: confirmed → `confirmed`, cancelled → `cancelled` (stock released).
3. **The reply parser can't match `" canceling"`** (stored with a leading space), and it doesn't normalise Arabic spelling (أ/ا, ة/ه) or accept "تمام يا فندم". Fixed.
4. **The confirmation outcome is never fed to the risk score** (`collectRiskInputs` passes `null`). Fixed.

## Batch 1 — built now
1. **Costs:**
   - `variant_costs`: effective-dated unit costs.
   - `order_lines.unit_cost_minor`: a snapshot taken at order time, so older orders keep their cost.
   - `business_costs`: monthly costs in the categories salaries, rent, ads, packaging, return shipping, courier fee, COD fee, other.
2. **Money chain** `GET /v1/finance/money-chain`: placed → delivered → collected → courier fees → due to you → product cost → business costs → real profit. Each line carries its source.
3. **Cash position** `GET /v1/finance/cash-position`: courier owes you now (delivered, not yet remitted) and cash out for delivery.
4. **Profit by product and by governorate; returns and RTO rate by governorate.**
5. **Dashboard:** "Needs you now" (to confirm / to ship / on hold / problems, longest waiting first) and a setup checklist.
6. **Confirmations:**
   - a queue page;
   - an outcome that moves the order;
   - resend, recorded through the notification sender (stub until a WhatsApp provider is connected);
   - a simulated customer reply that runs the real parser;
   - a confirmations report covering outcome counts, median time to confirm, confirmed → delivered rate, and per agent.

## Batch 1 — delivered and verified (2026-11-19)

**Database**, three additive migrations, portable to any Postgres:
- `20261119000300_finance_and_confirmations.sql`: `variant_costs`, `business_costs`, `order_lines.unit_cost_minor`, `payments.collected_at`, and confirmation tracking on `cod_tasks` / `cod_attempts`. RLS: costs are readable and writable only with `reports:finance`.
- `20261119000400_cost_snapshot_fn.sql`: `current_unit_cost()`. A sales agent's new order still snapshots the cost without being able to read the cost table.
- `20261119000500_business_cost_per_category.sql`: one amount per category per month, so saving is an idempotent PUT.

**API**:
- `finance/`: money chain, cash position, profit by product, by governorate, business costs, unit costs. New permissions `finance:read` / `finance:write` map to `reports:finance`, held by owner and finance only.
- `dashboard/`: attention queues and the setup checklist.
- `confirmations/`:
  - queue;
  - send and bulk send;
  - resolve, which moves the order;
  - customer reply, run through the parser;
  - report.

  A validated COD order now opens its confirmation task automatically.
- Risk: the confirmation outcome feeds the score. A second bug was also fixed here: the RTO history queries used the non-existent status `'returned'` instead of `'returned_to_sender'`, so refusal history always read 0.
- Every mutating route is audited and listed in OpenAPI; the invariant baselines are updated.

**Web**:
- Money page (`/finance/money`) and Costs page (`/finance/costs`) under a new "Money" nav section, visible with `finance:read` only.
- Confirmations page (`/confirmations`).
- Dashboard "Needs you now" panel and setup checklist. The duplicate KPI tiles are removed when the panel shows.
- All text is in Arabic and English.

**Pre-existing web type errors fixed** (the root `pnpm typecheck` didn't cover the web app; it does now):
- `SettingsPage` referenced an undefined `error` when a save failed, which crashed instead of showing the message.
- Invalid Tag tone on `ApiKeysPage`.
- `TrackPage` sent a non-existent `apiKey` to the public tracking endpoint.
- The KPI tiles passed an `accessibilityLabel` prop that was never declared.

**Verified**:
- Typecheck and lint are clean.
- Web: 100/100 tests pass.
- API suite on a fresh Postgres 16: 700 pass, 0 fail. New tests:
  - `finance.integration` (5);
  - `confirmations-dashboard.integration` (6, end to end through HTTP);
  - `confirmation-reply` (25 reply cases in Egyptian Arabic and English).
- Browser on the demo:
  - «تمام يا فندم» confirmed OP-10003;
  - «مين معايا؟» was left for a person;
  - "Cancelled" released OP-10004's stock;
  - the cost and margin saved;
  - the money chain shows −2,800 real profit with no deliveries yet;
  - the warehouse user gets 403 on money and costs.

**Not applied yet:** migrations 000300–000500 on the live Supabase project. Run `pnpm db:migrate:operix` against it when ready.

## Batch 2 — delivered (2026-11-21)

**Credentials & API keys** (`/connections`, owner only):
- An encrypted vault for provider credentials (migration `20261119000600_provider_connections.sql`). Values are encrypted with AES-256-GCM under `OPERIX_SECRETS_KEY`, and `OPERIX_SECRETS_KEY_PREVIOUS` keeps them readable during a key rotation.
- Secrets are never returned: the screen shows only the last 4 characters. Provider error messages are scrubbed of secret values, because Meta echoes a rejected token back.
- Providers:
  - WhatsApp Cloud API
  - Twilio SMS
  - SMTP
  - Paymob
  - Salla
  - EasyOrders
  - Claude (Anthropic)
  - any custom HTTPS API
- Each connection has a "Test" button. The custom-API test refuses private-network addresses (SSRF guard).
- Webhook URL to copy, plus Meta's verify handshake and signed inbound messages.
- COD confirmations now go out on the business's WhatsApp, falling back to SMS, and a WhatsApp reply confirms or cancels the order on its own. When nothing is connected the send is marked "simulated" and the screen says so.

**To ship** (`/shipping`):
- Confirmed orders in one list, oldest first.
- Bulk-create Bosta deliveries: one per order, never twice; the order moves to label created.
- Print up to 50 airway bills as one PDF (Bosta `mass-awb`).
- The dashboard's "to ship" card links here.
- To check against a live Bosta account: Bosta's readable docs confirm the endpoint and address format, but not the `receiver` field names or the create response shape. The client reads both defensively.

**Tests:**
- `connections-vault` (24)
- `connections.integration` (8, over HTTP)
- a Bosta bulk-create and labels test

The full API suite on a fresh Postgres 16 passes: 733 tests, 0 failing.

## Batch 3 — delivered (2026-11-21): the Bosla list is complete

- **Report library** (`/reports/library`):
  - 12 question-led reports: daily orders, top products, refusals by governorate, repeat refusers, best customers, stuck orders, delivery speed, return reasons, running out of stock, confirmations per agent, courier owes me, profit per product.
  - Download as Excel (right-to-left sheet in Arabic) or CSV. CSV cells are protected against formula injection, and the period is capped at one year.
  - Money reports need finance access.
- **Salla and EasyOrders order import:**
  - Orders arrive on the connection's webhook, signature or secret checked. Each external order becomes exactly one ERP order.
  - Failures (unknown SKU, no phone…) are kept with the reason and can be retried.
  - The credentials page shows the received orders.
  - Salla follows its documented `order.created` webhook. The EasyOrders mapper accepts its known field names and must be checked against a real payload.
- **WhatsApp confirmations, automated:**
  - quick-reply buttons ("✅ تأكيد الطلب" / "❌ إلغاء الطلب") when no template is set;
  - the first request is sent automatically;
  - resent every 4 hours up to 3 times, then handed to a person;
  - only for businesses with WhatsApp or SMS connected.
  - Settings: `CONFIRMATION_FOLLOWUP_MINUTES`, `CONFIRMATION_FOLLOWUP_HOURS` and `CONFIRMATION_MAX_SENDS`.
- **Bosta matching** (a tab on To ship): orders marked as with the courier but without a tracking number, and Bosta deliveries linked to no order, with one-click or typed linking.
- **Shopify and Bosta secrets encrypted:** every write seals the value and every read opens it. Values saved before are upgraded at server start.
- **⌘K / Ctrl+K command palette:** jump to any allowed page, start a new order, search orders. The sidebar was already grouped by job (Operations, Stock, Catalog, Money…); the new pages sit in those groups.
- **Test-suite fix:** two Shopify test files shared one test organization id and deleted each other's data when run in parallel.

Full API suite on a fresh Postgres 16: 760 tests pass, 0 fail. Web: 100 tests pass. Typecheck and lint are clean.

## Needs real accounts to finish verifying
- WhatsApp: a real phone number id and token; the webhook URL set in Meta.
- Bosta: create one delivery and print one label. The `receiver` field names and the create response aren't in Bosta's readable docs.
- EasyOrders: one real webhook payload, to confirm field names.
- Salla, Paymob, Twilio, SMTP, Claude: the test buttons call each provider's real read-only endpoint.
