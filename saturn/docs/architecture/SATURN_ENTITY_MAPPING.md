# SATURN — entity mapping (provider ↔ canonical)

Link tables are the identity map. "Design" rows are not built.

## Shopify (Admin GraphQL 2026-01)

| Shopify | SATURN | Link table / key | Notes |
| --- | --- | --- | --- |
| Product (`gid://shopify/Product/<n>`) | `products` | `shopify_product_links(product_id, shopify_product_id, shopify_hash, shopify_updated_at)` | hash prevents echo |
| ProductVariant | `variants` | `shopify_variant_links(variant_id, shopify_variant_id, inventory_item_id, synced_price_minor, synced_compare_at_minor)` | price baseline for 3-way merge |
| InventoryLevel (item × location) | `stock_balances` at `SHOPIFY-<location id>` | `shopify_stock_state(variant_id, location_id, last_quantity)` | 3-way stock merge baseline |
| Order | `orders` + `order_lines` | `shopify_order_imports(shopify_order_id, order_id, status, attempts, pushed_status)` | order name/number and placed time kept; unknown SKU → archived placeholder product `shopify-order-only` |
| Customer | `customers` | `shopify_customer_links(customer_id, shopify_customer_id, synced_hash)` | |
| Unit cost (InventoryItem.unitCost) | `variants` cost | `shopify_variant_links.cost_synced_minor` | |
| Fulfillment tracking | `shopify_order_imports.tracking_number/company` | | Bosta vs other carrier |
| Webhook delivery | `integration_inbox` | `delivery_id = X-Shopify-Webhook-Id` | event id kept in `event_id` |

## Bosta (API v2)

| Bosta | SATURN | Key | Notes |
| --- | --- | --- | --- |
| Delivery (`_id`, `trackingNumber`) | `shipments` | `carrier='bosta'`, `carrier_shipment_id`, `tracking_number` | |
| `state` code (10…105) | `shipments.status` + `shipment_events` | mapping in `bosta/status.ts` | late/older events kept in history only |
| `businessReference` | the SATURN order | set on create | lookup by reference is not documented by Bosta |
| Create request | `shipment_requests` | `idempotency_key = bosta-create:<orderId>` | pending/succeeded/failed/unknown |
| Webhook | `integration_inbox` | `delivery_id = bosta:sha256(tracking, state, timeStamp, _id)` | Bosta sends no event id |

## Odoo 20 (design)

External API JSON-2: `POST /json/2/<model>/<method>`, bearer API key (expires,
max 3 months), needs an Odoo plan with the external API. XML-RPC/JSON-RPC are
deprecated (removal planned for Odoo 22): do not build on them.

| Odoo model | SATURN | Link (to add) | Direction |
| --- | --- | --- | --- |
| `res.partner` | `customers` | `odoo_links(entity='customer', odoo_id)` | SATURN → Odoo |
| `product.product` | `variants` | `odoo_links(entity='variant')` | SATURN → Odoo |
| `sale.order` / `account.move` | `orders` / invoices | `odoo_links(entity='order'/'invoice')` | SATURN → Odoo |
| `stock.quant` | `stock_balances` | — | read for reconciliation only |

One generic `odoo_links(organization_id, connection_id, entity, saturn_id,
odoo_id, synced_hash, synced_at)` table instead of one per entity.

## Meta Ads (design)

Marketing API insights, read-only. Async report runs (`report_run_id`, poll
`async_status`); respect `x-fb-ads-insights-throttle`; error code 4 = rate
limited; data settles after ~28 days.

| Meta | SATURN (to add) | Key |
| --- | --- | --- |
| Ad account | `marketing_accounts` | `act_<id>`, timezone, currency |
| Campaign / ad set / ad | `marketing_campaigns` | Meta id |
| Insights per day | `marketing_spend_daily` | (account, campaign, date, attribution window) |
| Order attribution | `orders` UTM / `fbclid` from Shopify landing site | best effort, documented as estimate |
