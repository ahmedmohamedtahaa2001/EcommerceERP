# Madar: module inventory

Labels and method: [MADAR_SYSTEM_DISCOVERY.md](MADAR_SYSTEM_DISCOVERY.md). Filters, paging and export for each screen are in the earlier [product inventory](../../research/madar-competitive-analysis/MADAR_PRODUCT_INVENTORY.md) and are not repeated. Pages are under `https://getmadar.net/ar`, guides under `/en/documents`. `C/` = `saturn/apps/api/src/contexts/`.

| Module | Page or guide | What it holds | New or corrected in this study | SATURN equivalent |
| --- | --- | --- | --- | --- |
| Orders | `/orders`; `orders` | List, replacements, held store orders, with couriers, rejected | 22 statuses; saved courier history is a **snapshot** from the day the order was made; changing the phone drops the customer link | `C/sales/orders`, `C/sales/quotes`, `C/fulfillment/returns` |
| Held store orders | orders, review tab (MO-08) | Pending, retrying, failed, successful | Fix a missing SKU on the line; retry oldest first; can be locked by plan or wallet limits | `C/integration/webhook-inbox`, `C/platform/dlq`, Health Center |
| Call centre | `/call-center` (MO-04); `call-center` | Manual, rules, assigned, scheduled, transfers | Day-by-day plan; scheduled transfers with a 60-minute limit; 15 kinds of status can be handed out | `C/sales/confirmations`, `C/support/work-locks`; the leads rotation in `C/customers/leads` |
| Agent's own list | guide only | Next order, result, price edit, skip | Employees see tries used and next time | `/confirmations` page |
| Warehouse | `/warehouse?tab=…`; `warehouse` | Distribution, print, prepare, outgoing, returns, log | Needs-fix and ineligible groups; wrong-scan PDF; direct-to-shipping path without packing | `C/inventory/warehouse`, `C/fulfillment/shipments` |
| Products | `/products` (MO-09); `products` | Products, bundles, idle products, categories, places | Bundles are stored in the order as their items; lowest allowed price; idle since a chosen date | `C/catalog`, `C/inventory/stock`, `C/inventory/putaway` |
| Couriers | `/shipping-companies`; `integrations` | Accounts, rules | **Line Express is new: four couriers.** Accounts have names, a default, and archive. Rules page points to automations | `C/integration/integrations/bosta`, `C/sales/routing` |
| Stores | `/store-integration` (MO-16) | EasyOrder, Shopify, WooCommerce, TakeTheme; Lightfunnels in trial | An import can make **one draft purchase**, so opening stock still needs acceptance | `C/integration/integrations/shopify`, `connectors` |
| Sync history | `/store-integration/sync-history` | Runs, items, changes, tries, undo | Undo rules; own permission | `sync_runs`, `C/integration/health` |
| Accounts | `/accounts?tab=…`; `accounts` | Overview, expenses, supplier accounts, payments, month close, safes | Month-close columns and cards; previous month is suggested | `C/finance/finance`; no safes, no close |
| Collections | `/orders/collections` | Uncollected and collected orders | Columns; default fee; the "must cover" rule | `C/finance/settlements`, `C/finance/payments` |
| Purchases | `/purchases`, `/suppliers`; `purchases` | Invoices, suppliers, returns to supplier | Draft from store import; row-by-row edit of large invoices; change log | `C/inventory/suppliers`, `purchase-orders`, `receiving` |
| Issues | `/issues`; `issues` | Board by who must act | Only assigned people see an issue; target time sets the deadline | `C/sales/orders/exception-service.ts`, `C/support/tickets` |
| Team | `/employees`, `/roles`; `team` | Employees, roles | 303 permissions in 54 groups | `C/platform/users`, `packages/domain/src/rbac.ts` |
| Notifications | `/notifications` | All, unread, read | Postponed reminder also by email | `C/automation/notifications`, digest |
| Automations | `/automations` (MO-17); `automations` | Flows, runs, waiting runs, upsells | Protected statuses; a blocked change takes its own branch | `C/automation/recipes`, `playbooks`, `approvals` |
| Reports | `reports` (MO-19 to MO-24) | Orders, employees, WhatsApp, AI, courier by city, cancel reasons, collections | Cancels are split before and after shipping | `C/analytics/report-library` (19 reports, S-26) |
| Settings | `/settings`; `settings` | Ten tabs | Order path and stock rule are switches; a change applies to orders already in progress | `C/platform/settings` |
| API and MCP | `integrations`, `settings` | Keys with permissions, expiry, allowed addresses, limits | 20 calls in a burst per key, 40 per account; API must name a version | `C/platform/api-keys`, `apps/mcp` |
| Inbox, campaigns, SMS, AI | MO-26, MO-27, MO-31; MD-13, MD-17 | Messaging | Not studied again; out of scope for operations | `C/support/inbox`, `C/automation/recipes` |
| Plans, referrals | MO-30 | Madar's own billing | Not relevant | None needed |

## Observations worth keeping

| ID | Observation | Evidence | Meaning | SATURN equivalent and gap | Recommended | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| MM-1 | A "needs fix" group is offered **before** sending to the courier, with the missing fields in place | GUIDE `warehouse` | Fewer courier refusals | `C/integration/integrations/bosta/service.ts:182` lists orders to ship; errors come back per order | Check the known Bosta fields first and show them as fixable | Medium |
| MM-2 | Printing again never moves an order | GUIDE `warehouse` | Safe repeat | A SATURN label print does not set a status (UNKNOWN for every path) | Keep it that way | Medium |
| MM-3 | Wrong scans are kept and reported by product | GUIDE `warehouse` | Finds bad barcodes | Packing refuses wrong items (S-24), no report seen | P3 | Medium |
| MM-4 | Nine stock figures separate shelf, reserved, with couriers, sold, damaged by us, damaged by courier | SCREEN MO-09, GUIDE `products` | Owner can account for each piece | Buckets on hand, reserved, quarantined, damaged; "with courier" is not a stock figure | Show "with courier" from linked shipments only | High |
| MM-5 | One table pattern on every list | SCREEN MO-33 | Easy to learn | Design system in `apps/web/src/components/ui` | No action | High |
