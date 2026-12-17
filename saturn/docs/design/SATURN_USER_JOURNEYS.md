# SATURN — user journeys (owner first)

The primary user is the **owner** of an Egyptian Shopify clothing brand. They
open SATURN several times a day, often on a laptop, sometimes on a phone, to
answer two questions: *is the business OK?* and *what needs me?* Staff
(confirmation agents, warehouse, support, finance) use a few screens each and
get their own "My work" home (`lib/workspace`), which this redesign keeps.

Each module below: goal → what must be visible first → common actions →
where people get stuck today → the flow we design for → what can wait.

## Home (dashboard, `/`)
- **Goal:** know in five seconds how sales are going and what is waiting.
- **First:** one "Needs your attention" list (late orders, orders waiting for
  the customer's yes, orders to ship, on hold, failed deliveries, unanswered
  tickets, cash the courier still owes, low stock, sync problems) — only items
  with something waiting, each a link to the filtered work. Then revenue,
  orders, average order value and units for the chosen period **with the change
  against the previous period**.
- **Actions:** open the late orders, open confirmations/to-ship, switch period
  (7/30/90 days), open analytics, create an order.
- **Stuck today:** nine equal blocks; setup checklist on top; three blocks say
  "needs attention"; KPIs without context.
- **Flow:** attention → KPIs → trend + best sellers → order pipeline by stage →
  (setup checklist, demoted, only while incomplete).
- **Later:** detailed analytics, governorate profit, report library.

## Orders (`/orders`, `/orders/:id`)
- **Goal:** find an order fast; move orders through confirmation → shipping.
- **First:** stage tabs with counts (Needs action, Preparing, On the way,
  Delivered, Cancelled, Returned), search (number or phone), the period.
- **Actions:** search, filter (channel, payment, courier, governorate…),
  select rows for bulk actions, open an order, create an order.
- **Stuck today:** filters spread over four rows; active filters not visible
  as chips; a default 3-day window that can look empty on a quiet week (kept on
  purpose for volume — the empty state offers "show older").
- **Detail flow:** header (number, status, placed time, channel, total,
  customer) → what to do next (validate / confirm / ship) → items and totals →
  customer and address → shipping and tracking → timeline at the side.
- **Later:** raw sync sources, audit entries (in timeline).

## Products (`/products`, `/products/:id`)
- **Goal:** check what sells, fix prices/costs/stock, publish drafts.
- **First:** name + image, status, price, stock, sales.
- **Actions:** search, status filter, sort, open product, edit variant, import.
- **Stuck today:** names wrap to three lines; dates wrap; every draft shows red
  "0 units".
- **Flow:** list with compact rows → detail with variants table, sales panel,
  costs; edits go to Shopify through the queue (feedback says "queued / sent").

## Customers (`/customers`, `/customers/:id`)
- **Goal:** know who buys, who repeats, who has gone quiet; contact them.
- **First:** name, phone, orders, total spent, last order.
- **Actions:** search, filter (no order in 90 days, repeat…), open profile, edit.

## Stock & warehouses (`/inventory/*`, `/warehouse`, `/purchasing`)
- **Goal:** nothing sells out unseen; stock counts are right.
- **First:** availability per SKU and location, low-stock flags.
- **Actions:** adjust, transfer, count, receive, putaway.
- **Flow:** availability list with filters → row actions; ledger for history.

## Fulfilment & delivery (`/shipping`, `/delivery`, `/returns`, `/fulfillment`)
- **Goal:** ship today's confirmed orders; chase failed deliveries; process returns.
- **First:** what is ready to ship, what failed, what came back.
- **Actions:** create Bosta shipment, print, mark, start return.

## Money (`/finance/money`, `/finance/cod`, `/finance/costs`)
- **Goal:** know real profit and how much cash the courier still owes.
- **First:** courier owes you / out for delivery / with the courier, then the
  orders-to-profit waterfall with a source tag per line.
- **Actions:** change period, add costs, reconcile COD statements.

## Integrations (`/integrations`, `/integrations/health`, `/connections`)
- **Goal:** trust that Shopify and Bosta are in sync.
- **First:** each provider's status, last successful sync, last error.
- **Actions:** test connection, sync now, read failed items. The store link
  itself is only changed by the platform super admin (never from here).
- **Always visible:** "Synced 4 min ago" in the top bar, on every page.

## Manufacturing (`/manufacturing/*`)
- **Goal (owner):** are production orders on time; where is WIP stuck.
- **Goal (floor):** scan bundles, record output with big touch targets.
- Keep the floor layout; restyle the office screens with the shared kit.

## Cross-cutting rules
- Every number says its period and comparison.
- Every list: loading skeleton → error with retry → empty with next step → data.
- Status = icon/dot + text, never colour alone.
- Actions appear only when the person's permissions allow them.
- Arabic (RTL) is a first-class layout, not a mirror afterthought.
