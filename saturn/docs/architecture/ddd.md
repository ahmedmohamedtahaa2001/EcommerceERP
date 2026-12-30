# SATURN's Domain-Driven Design

SATURN's API is organized by **bounded contexts**: parts of the business that
each own their own language, rules and data. This page is the map: what each
context owns, how they may depend on each other, the shared language, and how
code inside a module is layered.

The rules below are checked automatically:

| Rule | Checked by |
| --- | --- |
| Every module belongs to exactly one context | `apps/api/tests/context-map.test.ts` |
| A context only uses the contexts its `uses` list names | same test |
| `infrastructure/` uses no context except `platform` ports | same test |
| Business code never imports the composition root | same test |
| `packages/domain` and `packages/shared` stay pure (no DB, HTTP, Node, app code) | ESLint (`eslint.config.mjs`) |

The machine-readable map is `apps/api/src/contexts/context-map.ts`.

## 1. Where things live

```
apps/api/src/
  app.ts  wiring.ts  server.ts  operations/   composition root: builds and connects everything
  contexts/<context>/<module>/                business code, one folder per module
  contexts/context-map.ts                     the bounded contexts and their allowed dependencies
  infrastructure/                             database access (supabase/), events, realtime, jobs, net
packages/domain                                pure domain model: governorates, order state machine, RBAC
packages/shared                                shared kernel types: money, phone, errors, clock
packages/contracts                             published language: Zod schemas + OpenAPI route list
```

## 2. The bounded contexts

| Context | Owns | Modules |
| --- | --- | --- |
| **sales** | Taking orders: intake from every channel, checks, COD confirmation, quotes, holds, order lifecycle, warehouse routing, fraud risk, cart recovery | orders, confirmations, quotes, channels, cart-recovery, risk, routing |
| **catalog** | What is sold: products, variants, SKUs, prices, availability | catalog, availability, bulk |
| **inventory** | Where stock is: locations, balances, reservations, movements, transfers, counts, receiving, putaway, purchasing, suppliers, reorder | inventory, stock, warehouse, receiving, putaway, purchase-orders, suppliers, reorder |
| **fulfillment** | Getting orders to customers: pick/pack, shipments, tracking, returns, delivery performance | fulfillment, shipments, tracking, returns, delivery-analytics |
| **finance** | Money: profit, COD with the courier, payments, settlements, reconciliation, accounting, supplier balances | finance, accounting, cash, supplier-accounts, cod, payments, settlements, reconciliation |
| **customers** | Who buys: profiles, lifecycle, segments, consent, duplicates, leads | customers, crm, customer-insights, segments, leads |
| **support** | Customer service: tickets, inbox, SLAs, work locks | support, tickets, inbox, work-locks |
| **analytics** | Read models: dashboard, KPIs, reports, scorecards, digest, exports | dashboard, kpis, reports, report-library, scorecards, digest, exports |
| **automation** | Rules that act for people: automations, recipes, playbooks, approvals, notifications | automations, recipes, playbooks, approvals, notifications |
| **manufacturing** | Making products: factory setup, versioned BOMs and routings, production demand and planning, manufacturing orders, jobs per step, shop-floor runs, materials store (fabric rolls, issues to orders), cutting (markers, lays, bundles), floor (bundles through the steps, WIP board), workforce (lines, workers and skills, shifts, downtime, handovers) (plan: `docs/plans/2026-12-14-manufacturing.md`) | engineering, planning, production, materials, cutting, floor, workforce |
| **integration** | The outside world: Shopify two-way sync, Bosta and carriers, connectors, outbound webhooks, sync engine | integrations, connections, webhooks, sync |
| **platform** | Shared kernel: sign-in, members and roles, API keys, audit, company and settings, super admin, reference data, system health | auth, users, api-keys, audit, company, settings, platform, platform-admin, meta, sandbox, observability, dlq, client-errors, geo |

### How the contexts relate

- **platform is the shared kernel.** Every context may use it (who is signed in,
  permissions, audit, settings). Change it carefully: everyone depends on it.
- **integration is the anti-corruption layer.** Shopify's and Bosta's models
  (GraphQL orders, fulfillments, inventory levels, delivery states) are
  translated at the edge (`integrations/shopify/inbound.ts`, `order-backfill.ts`,
  the Bosta status map) into SATURN's own language before any other context sees
  them. No other context calls Shopify or Bosta directly.
- **sales is upstream of fulfillment and finance.** An order flows
  sales → inventory (reservation) → fulfillment (shipment) → finance (COD,
  settlement, profit).
- **analytics is downstream only.** It reads other contexts' data to build
  reports; nothing should depend on analytics for business rules. The few
  existing links into analytics (inventory, fulfillment, customers) are
  reported and should move to events over time.
- **published language.** The HTTP API (`packages/contracts`) and the MCP tools
  are the contract with the console, agents and n8n.

Allowed dependencies today (beyond platform and infrastructure), from
`context-map.ts`:

```
sales        → automation, finance, integration, inventory, support
inventory    → analytics, catalog
fulfillment  → finance, integration, inventory, sales
finance      → sales
customers    → analytics, fulfillment
support      → finance
analytics    → customers, finance, integration
automation   → customers, integration
integration  → finance, fulfillment, inventory, sales
platform     → integration, inventory
catalog      → (none)
manufacturing → (none by import; reads product, order and stock rows through its own SQL and writes mfg_* tables plus each material's own product/variant row. Material stock moves through the inventory StockService, handed in by wiring.ts as the MaterialStockLedger port, so the movement and the factory record share one transaction)
```

This baseline is what the code does today. A new arrow needs a deliberate edit
of the map. The test also fails when an arrow is no longer used, so the map
stays true.

## 3. Ubiquitous language

Use these words in code, UI text and conversation, with these meanings.

| Term | Meaning |
| --- | --- |
| Organization (tenant) | One business using SATURN. All data is scoped to it (RLS). |
| Order | A customer's purchase. Numbered `OP-1xxxx` in SATURN; an imported one also carries Shopify's name (`#1234`). |
| Order line | One SKU and quantity on an order, at the unit price it was sold for. |
| Order state | `pending → validated → confirmed → allocated → label_created → shipped → out_for_delivery → delivered → closed`, plus `on_hold`, `cancelled`, `returned_to_sender` (`packages/domain/src/order-state-machine.ts`). |
| Hold / exception | An order that failed a check (address, phone, stock, product) and waits for a person. |
| COD | Cash on delivery: the courier collects and later settles the cash. |
| Confirmation | Calling or messaging the customer to confirm a COD order before shipping. |
| Product / variant / SKU | A product has variants; each variant has one unique SKU, the key shared with Shopify. |
| Placeholder product | Archived product tagged `shopify-order-only`, created when an order names a SKU SATURN doesn't have; merged into the real product when it arrives. |
| Location | A warehouse or store. Shopify's locations are `SHOPIFY-<id>`. |
| Stock bucket | `on_hand`, `reserved`, `quarantined`, `damaged` for a variant at a location. |
| Reservation | Stock held for a validated order until it ships or is released. |
| Movement | One change to a stock bucket, with a reason (`RECEIPT`, `COUNT_VARIANCE`, `ORDER_SHIPPED`, …). |
| Shipment | A parcel handed to a carrier (Bosta), with tracking events. |
| Settlement | The courier's statement of COD it collected and its fees, matched against orders. Not proof of a transfer. |
| Governorate | Egypt's first-level region (`packages/domain/src/geo.ts`); the delivery address's main key. |
| Pending write | A person's SATURN edit queued to be sent to Shopify (`shopify_pending_writes`). |
| Source of truth | Shopify and Bosta. The sync reads them; only a person's edits are sent back. |
| Work center | A line, machine or table in the factory, with capacity (minutes a day) and cost per hour. |
| Operation | A reusable factory step (cutting, side seams…), with standard minutes, in house or outsourced. |
| BOM | Bill of materials: the materials one piece needs, with waste, per product version. |
| Routing | The steps a product goes through, as a graph (steps can run side by side), per product version. |
| Version (BOM/routing) | `draft → active → archived`. Only a draft is edited; one active and at most one draft per product. |
| Production demand | Pieces of a variant needed, from a sales order line (to order) or for stock. Numbered `DM-YYYY-nnnn`. |
| Manufacturing order (MO) | Making one product in pieces per variant. Freezes the active BOM and routing at release. `draft → released → in_progress → completed`, or `cancelled`. Numbered `MO-YYYY-nnnn`. |
| Allocation | Pieces of an MO line set aside for one demand. |
| Job | One routing step of one MO. Receives pieces from the steps before it; a step after two parallel steps receives the smaller of the two. |
| Run | A piece of recorded work on a job: good, rework, scrap and hold. A job can never record more than it received. |
| Settlement (job) | Deciding rework or held pieces later: to good or to scrap. |

## 4. Layers inside a module

Modules keep one folder each. Their files already follow a layered naming
convention; new code must keep to it:

| Layer | Files | May use |
| --- | --- | --- |
| **Interface** (HTTP adapters) | `routes.ts`, `*-routes.ts` | application layer, contracts, platform auth and audit |
| **Application** (use cases, transactions) | `service.ts`, `*-service.ts` | domain layer, ports (store interfaces), other contexts through their services |
| **Domain** (rules, types, value objects, pure functions) | `types.ts`, `errors.ts`, pure helpers (e.g. `exception-sla.ts`, `idempotency-hash.ts`), `packages/domain` | nothing from infrastructure |
| **Infrastructure** (persistence, external APIs) | `pg-*.ts`, `*-store.ts`, carrier/Shopify clients | domain types, `infrastructure/` |

Guidelines:

- Put business rules in pure functions or `packages/domain`, and unit-test them
  without a database (as `planLineEdit`, `sameLines`, `mergeStock` are).
- A service depends on a store **interface** (a port in `types.ts`); the
  Postgres class implements it. Tests use in-memory fakes of the same port.
- Every query in request code runs through `withOrg` (`infrastructure/supabase`)
  so row-level security applies; `runAsServer` is for background and super-admin work only.
- Reach another context through its service, never its `pg-store.ts` or tables.
  Prefer a domain event (`packages/events`, the outbox) when the caller doesn't
  need an answer.

## 5. What comes next

This pass set the foundation: context folders, the map, the checks and this
page. Module internals were not rewritten. The next passes, one context at a
time, each shipped on its own:

1. **sales/orders as the reference:** split the module into `domain/`,
   `application/`, `infrastructure/`, `interface/` folders; make the Order an
   aggregate (lines and address change only through it); emit `OrderPlaced`,
   `OrderItemsChanged`, `OrderAddressChanged` events.
2. Remove the arrows into **analytics** (inventory, fulfillment, customers) by
   moving shared calculations into the owning context or into events.
3. Repeat for inventory, fulfillment, finance, then the rest.

Each pass keeps behaviour identical and must pass lint, typecheck, unit tests
and the DB integration tests (`RUN_DB_TESTS=1 pnpm test`, local database).
