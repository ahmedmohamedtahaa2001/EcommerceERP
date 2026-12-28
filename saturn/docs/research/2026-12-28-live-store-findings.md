# Live store findings, 2026-12-28

Numbers were read from the live database in transactions locked to read-only and rolled back.
Order history was still importing (2,724 orders, back to 2025-03), so counts keep growing.
Nothing below is fixed yet unless it says so; each item names the decision it needs.

## The 11 findings

| # | Finding | Root cause | Where | Impact | Proposed fix | Migration | Test to add | Owner decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 70 of 428 Shopify products not imported | SKU is SATURN's key: a variant with a blank SKU is skipped, and of two variants sharing one only the first is linked. The sync step still says "success" | `shopify/product-sync.ts` (`missing-sku`, `duplicate-sku-in-shopify`); `products`, `variants`, `shopify_variant_links` | Their stock, cost and sales are missing. All 96 variants sold on the website are in | Give each variant its own SKU in Shopify; show the list as a to-do and mark the step "partial" | No | Step is partial when products are skipped | Fix SKUs in Shopify, or let SATURN invent them? |
| 2 | "Late orders" is misleading | Counts every open order placed more than 3 days ago, however old | `analytics/dashboard/service.ts` `today()`; `orders.created_at` | 1,250+ alerts hide the two orders that matter now | Split "late" from "old, never closed" by a start date | A start-date setting | One old and one recent order | Which date did SATURN take over? |
| 3 | Failed deliveries counted in the wrong week | Uses `orders.updated_at`, which is the import time | same, `failedDeliveries`; `codUnpaid` has the same fault | All old returns showed as "this week" | Use the time the order became returned | Maybe: store Shopify's own time for that step | Old return imported today is not counted | No |
| 4 | Confirmations page empty | It lists `cod_tasks`. Only `POST /v1/cod-tasks` creates one; importing an order does not. The real store has 0 | `sales/risk/service.ts` `createTask`, `sales/confirmations/service.ts` | Staff have no confirmation list | Create a task for each new unpaid COD order from Shopify | No | New order gets one task, an old import gets none | Should every new COD order be confirmed in SATURN? |
| 5 | Failed imports with no reason | The row is first saved as `failed` and corrected when done, so an order being imported looks failed. An unexpected error leaves it that way and is only logged | `shopify/service.ts` `importOrder`, `order-backfill.ts` `processPage`; `shopify_order_imports` | False alarms; a real fault has no explanation. Three real failures do say why: two phone numbers, one email | Save as `processing`; store the reason for unexpected errors | Yes, if `processing` is a new status | Unexpected error leaves a reason | No |
| 6 | Profit shows 100% | No active product has a cost (96 of 96), and a missing cost counts as 0 | `finance/order-profit.ts`, `finance/service.ts`; `variant_costs` | Profit looks much higher than it is. The order page does warn about it | Show "unknown" instead of a percentage when a cost is missing | No | Missing cost gives no margin | Enter the costs; hide or keep the figure? |
| 7 | Customer page 9 px too wide on phones | The orders column can't shrink below its table | `customers/CustomerDetailPage.tsx:121` | Cosmetic | `min-w-0` on the column | No | Width check at 390 px | No |
| 8 | Some roles open New Order but can't save | The page has no permission check; only its buttons do | `app/router.tsx:297` | Wasted typing; the server does refuse | Guard the route with `orders:write` | No | Viewer sees "no access" | No |
| 9 | Bosta not connected | No Bosta account is saved for the store | Integrations page | No shipping, tracking or courier money | Connect **after** the payment fix is live | No | n/a | Provide the Bosta key |
| 10 | Instant updates off | Off by default, by design | `shopify/webhooks`, Platform page | Changes arrive hourly | Turn on after the history import ends | No | Exists | Turn it on? |
| 11 | No barcodes | None of the 96 active variants has one in Shopify | `variants.barcode` | Scanning can't be used | Fill barcodes in Shopify; they sync by themselves | No | n/a | Use SKU as barcode, or real ones? |

## Old pending orders

All are cash on delivery, "open" and "payment pending" in Shopify, with nothing fulfilled.

| Placed | Pending | Cancelled | Delivered | Returned | Shipped |
| --- | --- | --- | --- | --- | --- |
| 2025-06 (part) | 56 | 187 | 23 | 24 | 66 |
| 2025-07 | 168 | 112 | 0 | 0 | 1 |
| 2025-08 | 318 | 183 | 0 | 0 | 0 |
| 2025-09 | 391 | 222 | 0 | 0 | 0 |
| 2025-10 | 274 | 111 | 0 | 0 | 0 |
| 2025-11 | 45 | 57 | 0 | 0 | 0 |
| 2025-12 | 0 | 1 | 0 | 0 | 0 |
| 2026-06 to 2026-10 | 0 | 90 | 108 | 84 | 0 |
| 2026-11 and 12 | 2 | 3 | 1 | 1 | 0 |

- 1,254 were pending at 19:04 UTC (E£2,148,669 in total); 1,252 of them were placed before December 2025.
- From July to November 2025 almost no order was marked fulfilled in Shopify, delivered or not. The likely reason is that shipping was not recorded in Shopify then; the data can't prove it.
- **Their delivery status can't be established from Shopify or SATURN.** One (#5530) has a tracking number. The courier's statements for those months would settle it.
- The dashboard mixes these with today's work. Only #7808 (2026-11-17) and #7813 (2026-12-19) are recent.
- Examples: #5530, #5637, #5918, #6420, #7034, #7419.
- **Decision:** match them against courier records, or keep them as history outside the alerts. Nothing was changed.

## Production operator role

`je-x-store.production.operator` has the role `manager`; it should be `production_operator`. The role exists on both stores with the right three permissions, the fake store's operator is correct, and no other real-store role is wrong. So the account is a one-off, but the add-account form started on "Manager", which makes the mistake easy; it now starts empty (fixed on this branch).

To correct it: Platform → je-x-store → the account → Role → Production operator. Or, as the database owner:

```sql
begin;
update memberships set role = 'production_operator'
 where id = '31fe2761-0f71-4bec-8891-a9b4e0749d4a'
   and organization_id = '575c75c9-1aee-4cba-a219-b962bff01056' and role = 'manager';
-- must say UPDATE 1; otherwise: rollback;
commit;
```
