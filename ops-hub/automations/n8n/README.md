# Shopify ⇄ ERP sync workflows (n8n)

Three importable workflows. Each one calls the ERP API, so every change reaches Shopify and every Shopify edit reaches the ERP.

| File | Trigger | What it does |
|---|---|---|
| `01-shopify-change-to-erp.json` | Shopify `products/create`, `products/update`, `products/delete` webhooks | Runs a full ERP ⇄ Shopify product sync (`POST /v1/integrations/shopify/product-sync`) |
| `02-erp-change-to-shopify.json` | `POST /webhook/erp-product-changed` with `{ "productId": "…" }` | Pushes one product to Shopify (`POST /v1/integrations/shopify/products/:id/push`) |
| `03-scheduled-full-sync.json` | Every 6 hours | Full reconcile, as a safety net for missed webhooks |

## Setup

1. **Import** each file in n8n: *Workflows → Import from file*.
2. **Environment variables** (n8n → Settings → Variables, or the container env):
   - `ERP_API_URL`: the ERP API base, e.g. `http://localhost:3001`
   - `ERP_API_KEY`: an ERP API key with scopes `products:read` and `products:write`
   - `SHOPIFY_WEBHOOK_TOKEN`: a long random string; Shopify calls the webhook with it in the query string
   - `ALERT_FROM_EMAIL`, `ALERT_EMAIL`: where failure alerts go
3. **Credentials**: in the *Alert* email nodes, select your SMTP credential (the placeholder id must be replaced).
4. **Shopify webhooks**: in Shopify admin → Settings → Notifications → Webhooks, add three webhooks with format JSON:
   - Event `Product creation`, `Product update`, `Product deletion`
   - URL `https://<your-n8n-host>/webhook/shopify-products?token=<SHOPIFY_WEBHOOK_TOKEN>`
5. **Activate** the workflows.

## Notes

- **The ERP already pushes each change to Shopify** the moment it's saved (the catalog write hook). Workflow 02 is the same push routed through n8n, so retries and alerts apply. Use it if you want n8n to own the trigger; to make the ERP call it, point the ERP's change hook at that webhook URL.
- **Loops are safe.** When the ERP pushes a change, Shopify fires `products/update`, workflow 01 runs, and the sync finds nothing new because content hashes match, so nothing is written back.
- **Busy protection:** if a sync is already running, the ERP answers 409 and the HTTP node retries every 10 seconds, up to 5 times.
- **Shopify needs a 200 response quickly,** so the webhook responds on receipt (`responseMode: onReceived`) and the sync runs after it.

## Quick tests

```bash
# Full sync (what workflows 01 and 03 call)
curl -s -X POST -H "X-API-Key: $ERP_API_KEY" "$ERP_API_URL/v1/integrations/shopify/product-sync"

# Push one product (what workflow 02 calls)
curl -s -X POST -H "X-API-Key: $ERP_API_KEY" "$ERP_API_URL/v1/integrations/shopify/products/<productId>/push"

# Trigger workflow 02 from outside
curl -s -X POST -H "content-type: application/json" -d '{"productId":"<productId>"}' "https://<your-n8n-host>/webhook/erp-product-changed"
```
