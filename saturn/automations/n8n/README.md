# n8n workflow templates (01–06)

> **None of these is needed to run SATURN.** It syncs products by itself (01–03), and tells the team about late problems and stalled work (05, 06) through its alerts and the morning report. 04 (chat → lead) is useful only if you have a chat tool outside SATURN. They stay for teams that already use n8n.

Six importable workflows. **Each file opens in n8n with a 📘 *Guide – read me first* note** on the canvas. The note covers what the workflow does, how it works node by node, what it needs (env vars, API key scopes, credentials, outside setup), how to test it and turn it on, and troubleshooting.

> The four live SATURN automations (order intake, abandoned carts, delivery & COD, approvals & morning report) run on the n8n server. They are documented in the root [README → n8n automations](../../../README.md#n8n-automations).

## Shopify ⇄ ERP sync (01–03)

Three workflows. Each one calls the ERP API, so every change reaches Shopify and every Shopify edit reaches the ERP.

| File | Trigger | What it does |
|---|---|---|
| `01-shopify-change-to-erp.json` | Shopify `products/create`, `products/update`, `products/delete` webhooks | Runs a full ERP ⇄ Shopify product sync (`POST /v1/integrations/shopify/product-sync`) |
| `02-erp-change-to-shopify.json` | `POST /webhook/erp-product-changed` with `{ "productId": "…" }` | Pushes one product to Shopify (`POST /v1/integrations/shopify/products/:id/push`) |
| `03-scheduled-full-sync.json` | Every 6 hours | Full reconcile, as a safety net for missed webhooks |

### Setup

1. **Import** each file in n8n: *Workflows → Import from file*.
2. **Environment variables on the n8n server/container.** n8n → Settings → Variables will **not** work, because these nodes read `$env.*` and Variables are read as `$vars.*`. n8n 2.x blocks `$env` in nodes by default, so also set `N8N_BLOCK_ENV_ACCESS_IN_NODE=false` and restart n8n:
   - `ERP_API_URL`: the ERP API base, e.g. `http://localhost:3001`
   - `ERP_API_KEY`: an ERP API key with scopes `products:read` and `products:write`
   - `SHOPIFY_WEBHOOK_TOKEN`: a long random string; Shopify calls the webhook with it in the query string
   - `ALERT_FROM_EMAIL`, `ALERT_EMAIL`: where failure alerts go
3. **Credentials**: in the *Alert* email nodes, select your SMTP credential (the placeholder id must be replaced).
4. **Shopify webhooks**: in Shopify admin → Settings → Notifications → Webhooks, add three webhooks with format JSON:
   - Event `Product creation`, `Product update`, `Product deletion`
   - URL `https://<your-n8n-host>/webhook/shopify-products?token=<SHOPIFY_WEBHOOK_TOKEN>`
5. **Activate** the workflows.

### Notes

- **The ERP already pushes each change to Shopify** the moment it's saved (the catalog write hook). Workflow 02 is the same push routed through n8n, so retries and alerts apply. Use it if you want n8n to own the trigger; to make the ERP call it, point the ERP's change hook at that webhook URL.
- **Loops are safe.** When the ERP pushes a change, Shopify fires `products/update`, workflow 01 runs, and the sync finds nothing new because content hashes match, so nothing is written back.
- **Busy protection:** if a sync is already running, the ERP answers 409 and the HTTP node retries every 10 seconds, up to 5 times.
- **Shopify needs a 200 response quickly,** so the webhook responds on receipt (`responseMode: onReceived`) and the sync runs after it.

### Quick tests

```bash
# Full sync (what workflows 01 and 03 call)
curl -s -X POST -H "X-API-Key: $ERP_API_KEY" "$ERP_API_URL/v1/integrations/shopify/product-sync"

# Push one product (what workflow 02 calls)
curl -s -X POST -H "X-API-Key: $ERP_API_KEY" "$ERP_API_URL/v1/integrations/shopify/products/<productId>/push"

# Trigger workflow 02 from outside
curl -s -X POST -H "content-type: application/json" -d '{"productId":"<productId>"}' "https://<your-n8n-host>/webhook/erp-product-changed"
```

## Sales and operations workflows (04–06)

| File | Trigger | What it does |
|---|---|---|
| `04-chat-to-lead.json` | `POST /webhook/chat-to-lead` from your chat tool (header `x-token`) | Creates a lead with what to record from a chat: `channel`, `source`, `product`, `summary`, `quantity`, `nextStep`, `nextStepAt` (`POST /v1/leads`). Operix routes it: returning customer → same rep, otherwise round-robin; unanswered → reassigned. |
| `05-overdue-problem-to-telegram.json` (**waits for SATURN webhooks**) | SATURN webhook `exception.overdue` | Would post the overdue problem to a Telegram chat |
| `06-daily-stalled-work-to-telegram.json` | Workdays 09:00 | Sends the "stalled inquiries and who holds them" report (`GET /v1/report-library/stalled-leads`) to Telegram |

Extra variables: `CHAT_WEBHOOK_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ERP_WEB_URL`.
The API key needs `orders:write` (04) and `reports:read` (06). Create keys in the SATURN console → **API keys**.

**Workflow 05 cannot start yet.** SATURN does not send webhooks: `POST /v1/webhook-subscriptions` answers `409 webhooks-not-available`. Until sending is built, use the morning report or workflow 06.

Workflow 05 does not verify SATURN's `x-saturn-signature` header yet, so keep its URL private. Workflow 02 has no token check either.

Workflow 06 runs `0 9 * * 0-4`, which is **Sunday–Thursday** at 09:00 in the n8n instance timezone.

SATURN also sends its own morning report (Reports → Morning report) without n8n; these templates are for
teams that already run their automations in n8n.
