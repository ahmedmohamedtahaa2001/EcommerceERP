# Shopify refunds in SATURN's money figures

**CONFIRMED** = read in the code and reproduced by a test, or stated by Shopify's documentation. **LIKELY** = good but indirect evidence. **UNKNOWN** = not established. No live store or production data was read.

## Result

**The double subtraction was real (CONFIRMED).** It was in one place: profit per order (`loadOrderProfits`, `contexts/finance/finance/order-profit.ts`). An order's total already leaves out refunded items and shipping, and profit subtracted the refund again. It is fixed in the code, not deployed.

## What Shopify's fields mean

| Field (Admin API 2026-01) | Shopify's words | Saved in SATURN as |
| --- | --- | --- |
| `currentTotalPriceSet` | "The total price of the order, after returns" | `orders.total_minor` |
| `currentShippingPriceSet` | "after applying refunds and discounts" | `orders.shipping_fee_minor` |
| `totalPriceSet` | "The total price of the order, before returns" | `shopify_order_imports.payload.total_price` |
| `totalRefundedSet` | "The total amount that was refunded" | `shopify_order_imports.refunded_minor` |
| `LineItem.currentQuantity` | "excluding refunded and removed units" | order lines, only while the order is pending or on hold |

Sources: [Order](https://shopify.dev/docs/api/admin-graphql/2026-01/objects/Order), [LineItem](https://shopify.dev/docs/api/admin-graphql/2026-01/objects/LineItem).

- **The current total follows the items, not the cash (CONFIRMED for items).** Shopify's own [REST example](https://shopify.dev/docs/api/admin-rest/2026-01/resources/order) has a 598.94 order with two refunded items worth 399.29 and only 209.00 paid back. Its `current_total_price` is 199.65 = 598.94 − 399.29.
- **An amount refunded with no item does not lower the current total (LIKELY).** Shopify books it as an "order adjustment" for "the difference between a calculated and actual refund amount" ([OrderAdjustment](https://shopify.dev/docs/api/admin-graphql/2026-01/objects/OrderAdjustment)). The documentation does not state the effect on the total.
- **`totalPriceSet` includes order edits but not refunds (LIKELY).** Said by an account that appears to be Shopify staff, in a [forum thread](https://community.shopify.dev/t/unexpected-change-in-total-price-field-after-refund-in-rest-api/32804). The same thread shows a store where this field moved after a refund, with no confirmed cause.

## The rule now

`splitRefunds` is the only place a refund is taken off an order:

1. Refunds = the larger of Shopify's refunded total and SATURN's own refunds.
2. Already lost from the total = original total − current total.
3. Charged = current total + the part of the refunds already lost from it.
4. Kept = charged − refunds.

The screens keep the same columns. "Revenue" now shows the amount before the refund.

## Before and after

Order of 350.00: three items at 100.00 plus 50.00 shipping. Product cost and fees are left out.

| Case | Shopify's current total | Refunded | Kept, before | Kept, now |
| --- | ---: | ---: | ---: | ---: |
| Full refund | 0 | 350 | **−350** | 0 |
| One item refunded | 250 | 100 | **150** | 250 |
| Shipping refunded | 300 | 50 | **250** | 300 |
| Amount only, no item | 350 | 40 | 310 | 310 |
| Whole order refunded as an amount | 350 | 350 | 0 | 0 |
| An item, then 20 more | 250 | 120 | **130** | 230 |
| Item of 100 added by an edit, another refunded | 350 | 100 | **250** | 350 |
| Unpaid item taken off, nothing refunded | 250 | 0 | 250 | 250 |
| Approved in SATURN, then the same in Shopify | 250 | 100 | **150** | 250 |

Bold is wrong. A refund after delivery and cash collection follows the same rule. Cancelled orders are left out of profit. The restock choice changes stock, not the refund arithmetic.

## Which figures were affected

| Figure | Uses | Double subtraction |
| --- | --- | --- |
| Profit by order, its page total and margin; the profit card on the order page | total and refunds | **Yes, fixed** |
| Money chain, dashboard, order summaries, morning report, exports, report library, customer spend | the order's total or statement cash | No: refunds are never subtracted there |
| Profit by product and by governorate | order lines | No |
| Refund lists, customer timeline, "has refunds" filter, inspection warning | refund rows or a yes/no | No |
| MCP | asks for a refund, shows no profit | No |

## The same refund can't apply twice

- `refunded_minor`, the original total and the order's totals are **set** to Shopify's latest figures, never added to.
- The order webhook only creates orders. A repeated or late copy returns the existing order unchanged.
- A refund notice only asks for a sync; its amounts are not used.
- If Shopify's answer has no refunded amount, the known amount is now kept. It used to become 0.

One test repeats the sync and the webhook, sends an old webhook after the refund, runs three together, then walks the whole history again. The figures stay the same and there is one order. **Not covered:** two servers syncing at once; an older answer saved last would stand until the order is next read.

## Orders already in SATURN

- Profit is calculated when the screen opens and is not stored, so item and shipping refunds are right as soon as the code is deployed. **No repair is needed for the double subtraction.**
- Some older imports did not keep the original total. For those, Shopify's refund is taken as already in the total. **An amount-only refund on them is not subtracted until the order is read from Shopify again**, so profit is too high by that amount.
- The normal sync re-reads only changed orders. To correct the rest at once, set `facts_checked_at = null` on imports with `refunded_minor > 0` and no `payload.total_price`. The next sync then reads them. This is a production write and needs the owner's approval.

Read-only count of those orders:

```sql
select count(*), sum(refunded_minor) from shopify_order_imports
 where status = 'imported' and refunded_minor > 0 and not payload ? 'total_price';
```

## Still open

These existed before and were not changed:

1. **Returned items still carry their product cost** when refunded after the order left pending or on hold, so profit is too low if they went back to stock.
2. **Profit by product and by governorate ignore refunds**: they use the lines SATURN holds.
3. **The Money chain ignores refunds made after courier cash was collected**, and amount-only refunds on prepaid orders. Its profit is too high by those amounts. Totals and customer spend also miss amount-only refunds.
4. **Different refunds in SATURN and Shopify** on one order count as the larger, not the sum. SATURN refunds waiting for approval already count.
5. **Item returned but less money given back**: SATURN follows Shopify's current total, so the money the store kept is not counted.
6. **If Shopify's original total does not fall when an unpaid item is removed**, a later amount-only refund on that order can be hidden, up to the item's value.

## Fulfilment, checked briefly

- Repeated pulls set the same status. Orders only move forward, and the change is refused if the order moved in the meantime (`expectedFrom`).
- If SATURN's fulfil request succeeds but the answer is lost, the next try finds no open fulfilment and creates none. The stock baseline is then not lowered. Read in the code, not tested.
- One delivered parcel marks the whole order delivered, and only the first five fulfilments are read. This matters for orders sent in several parcels.
