# SATURN architecture map

Date: 2026-12-29. Read from code at `32c0ee1704` (`fix/p0-cod-partial-collection`), plus the unreleased `fix/qa-e2e-20261228` where named. Line numbers are from `32c0ee1704` and may move after the merge.

Nothing here was run, and no live system was opened. Live facts come from the programme brief and are marked *(brief)*.

**Labels.** CONFIRMED: read in the code end to end. LIKELY: follows from the code, one link not seen. HYPOTHESIS: a possible explanation. UNKNOWN: not established.
**Paths.** `C/` = `apps/api/src/contexts/`, `SH/` = `C/integration/integrations/shopify/`, `BO/` = `C/integration/integrations/bosta/`, `W/` = `apps/web/src/`.

## 1. The short answer

- SATURN is one program (API, console and background timers together) on one Postgres database. That is the right size. Keep it.
- The order state machine is sound, but **the Shopify pull does not use it**. It writes `shipped`, `delivered`, `returned_to_sender` and `cancelled` straight to the order.
- "With the courier" is written out by hand in 8 places in the API and domain code and 2 lists in the console, with **three different meanings**. None checks that a courier parcel exists. That is how 71 old orders became the whole "with courier" cash figure.
- The code has a working webhook inbox, but on live it has received nothing *(brief)*. Live runs on timers.
- Three event mechanisms are built but not connected: the outbox worker, the dead-letter queue and outbound webhooks.
- A push to `main` is a production release. Migrations are run by hand, before the push. No preview environment is defined in the repository.

## 2. Architecture map

```mermaid
flowchart TB
  subgraph Outside
    SHOP[Shopify Admin API 2026-01]
    BOSTA[Bosta API]
    MSG[WhatsApp / SMS / email]
    AI[AI agents]
  end
  subgraph Railway["Railway: one Docker container"]
    WEB[Console: React files served by the API]
    API[Fastify API: routes, services, stores]
    INBOX[Webhook inbox worker, 5 s]
    SCHED[Sync scheduler: hourly, and about 20 s after a change]
    TIMERS[Timers: Bosta 10 min, confirmations 5 min, recipes 2 min, leads 1 min, digest 10 min]
  end
  PG[(Supabase Postgres: row security, triggers)]
  REDIS[(Redis: sessions, rate limits, stock lock)]
  WEB -- REST and live events --> API
  AI --> MCP[MCP server] --> API
  API --> PG
  API --> REDIS
  SHOP -- signed webhooks --> API
  BOSTA -- webhook with secret --> API
  API -- store once --> PG
  PG --> INBOX
  INBOX --> API
  SCHED -- reads; sends people's edits --> SHOP
  TIMERS -- reads --> BOSTA
  TIMERS --> MSG
  SCHED --> PG
  TIMERS --> PG
```

### 2.1 Parts

| Part | What it is | Evidence |
| --- | --- | --- |
| Start | `server.ts` builds two database pools (requests; long-lived locks), Redis, the Shopify write guard and throttle, then the app | `apps/api/src/server.ts:13-73` |
| Composition root | `wiring.ts` builds every object, `app.ts` mounts routes, `operations/register.ts` mounts the operations routes | `apps/api/src/wiring.ts`, `app.ts` |
| API | 12 bounded contexts, about 58,000 lines. `integration` is the largest (15,500) | line count |
| Contracts | Zod schemas and the route list | `packages/contracts/src/openapi.ts` |
| Domain | Order state machine, governorates, roles, manufacturing rules. No database or HTTP | `packages/domain/src/` |
| Console | React, Vite, TanStack Query; one folder per screen; Arabic and English | `W/pages/` |
| MCP | 11 tools that call the HTTP API; no direct database access | `apps/mcp/src/tools.ts`, `client.ts` |
| Database | 50 migrations, about 130 tables | `supabase/migrations/` |

### 2.2 Sign-in and access

- Every request opens an empty user scope; the authenticator fills it in (`app.ts:255`, `infrastructure/supabase/request-context.ts`).
- `withOrg` runs each query in one transaction as that user, so row security applies (`infrastructure/supabase/with-org.ts`).
- Routes also check a permission with `requirePermission`. A database refusal (42501) becomes a 403 (`app.ts:813-833`).
- **API keys and background work have no session user, so row security does not limit them.** For them, the route check and the `organization_id` filter are the only protection.
- Only the super admin can change a store link. A database trigger enforces it (`20261201000300_platform_admins.sql:53`).

### 2.3 Background work

All of it runs inside the API process. Postgres advisory locks stop two servers from doing the same job (`infrastructure/jobs/exclusive.ts`, `C/integration/sync/tenant-lock.ts`).

| Job | Every | Evidence |
| --- | --- | --- |
| Full sync | 60 min; about 20 s after a change; at least 60 s apart | `wiring.ts:497-502`, `C/integration/sync/scheduler.ts` |
| Bosta deliveries | 10 min, first pass 5 s after start | `wiring.ts:710-749` |
| Webhook inbox | On arrival, and every 5 s | `C/integration/webhook-inbox/worker.ts:51-58` |
| COD confirmation follow-ups | 5 min | `wiring.ts:756-786` |
| Unanswered leads | 1 min | `wiring.ts:792-814` |
| Recipes (customer messages) | 2 min | `wiring.ts:841-862` |
| Morning digest | Checked every 10 min | `wiring.ts:817-838` |
| Expired reservations | **Nothing calls it** here; the QA branch adds a 1-minute job | `C/inventory/stock/reservation-service.ts:164` |

### 2.4 Webhooks: is the inbox really used?

**CONFIRMED: the code uses it.** Outside tests, `wiring.ts:550` always passes the inbox in. These three routes store the delivery, answer at once, and let the worker process it:

- Shopify new orders: `SH/routes.ts:71-137`
- Shopify store changes: `SH/routes.ts:179`
- Bosta states: `BO/routes.ts`, topic `delivery-state`

Two webhooks do not use it. `app/uninstalled` is handled in the request on purpose. The generic carrier webhook uses `processed_events` instead (`C/fulfillment/shipments/webhook-routes.ts:50`).

**On live it held 0 rows for Shopify and Bosta *(brief)*.** So no verified webhook was stored in the period the table covers. Processed rows are deleted after 30 days, so 0 does not prove "never".

| Provider | Why it may be empty | Label |
| --- | --- | --- |
| Bosta | Nothing in the code registers a Bosta webhook. A person must paste the address and secret into Bosta's dashboard | LIKELY |
| Shopify | `orders/create` is registered only when the super admin saves the store link, best effort (`C/platform/platform-admin/service.ts:436-450`). It may have failed, or no order may have arrived since | HYPOTHESIS |
| Shopify changes | "Instant updates" is off by default | CONFIRMED in code; live setting UNKNOWN |

The Health Center does not show whether a webhook is registered, or that none has ever arrived. Its own document lists this as a limit.

### 2.5 Sync steps and checkpoints

One run per business at a time. The order in the code (`C/integration/sync/sync-service.ts:335-414`) is:

edits → products → costs → orders → customers → order-status → stock → deliveries → order-history

| Step | Checkpoint | Weakness |
| --- | --- | --- |
| orders | `shopify_connections.orders_pulled_at`, with 10 min overlap; a cut-off pass marks the last order read | None found |
| order-history | `orders_history_before`, `orders_history_done` | None found |
| products | `products_pulled_at`, `products_full_at` | Not re-checked here |
| deliveries | `bosta_connections.history_page`, `history_done` | **P0.** A repeated page is taken as "all history read" (`BO/service.ts:883-888`) and saved for good (`:928-933`) |
| order-status | `shopify_order_imports.pushed_status` | Runs only for stores in `SHOPIFY_WRITE_SHOPS`; otherwise skipped (`sync-service.ts:382-383`) |
| edits | `shopify_pending_writes`: 5 tries, about 1, 5, 15, then 60 min apart | None found |

The deliveries step always reports success, whatever it read (`sync-service.ts:406-410`). So Health shows deliveries as "fresh" even when paging is broken.

### 2.6 Loading, caching and live updates

- The console keeps a list fresh for 30 s and does not reload on window focus (`W/app/providers.tsx`).
- Every change sends a small "orders changed" notice through Postgres to all open consoles (`infrastructure/realtime/event-bus.ts`).
- Lists use keyset paging. Dashboard order counts come from a summary query, not from downloading orders.
- There is no server-side data cache. None is needed at this size.

### 2.7 Errors and visibility

| Mechanism | State |
| --- | --- |
| Problem responses with a request id; 5xx logged | Works (`app.ts:813-878`) |
| `sync_runs` with one result per step | Works |
| Health Center (`/integrations/health`) | Works; read-only |
| Webhook inbox: 8 tries, then `dead`, with a retry button | Works in code; unused on live *(brief)* |
| Audit log | Every changing route, enforced by a test. One listed gap: the generic carrier webhook |
| Status changes made by a sync | Not in the audit log one by one; only on the order timeline |
| `dlq_entries` | **Nothing calls the writer.** Always empty |
| `outbox_events` | Written by catalog and exceptions only. **The worker is never started** (`infrastructure/events/worker.ts:27` has no caller), so rows only pile up |
| Outbound webhooks | Subscriptions can be saved, but **nothing calls `enqueue`** (`C/integration/webhooks/outbound-service.ts:127`), so none is ever sent |

### 2.8 Deployment

| Question | Answer | Label |
| --- | --- | --- |
| How does code reach production? | Railway builds `saturn/Dockerfile` when `main` is pushed *(brief, CLAUDE.md)*. The repository has no Railway config file | LIKELY |
| Do migrations run on deploy? | **No, not from the image.** It only starts the server (`Dockerfile`, `CMD`); its header says the schema is applied separately with `pnpm db:migrate:operix` | CONFIRMED |
| Could Railway run a pre-deploy command? | Only its dashboard would show that | UNKNOWN |
| Does CI block a deploy? | CI runs on push to `main` and on pull requests. Nothing in the repository makes Railway wait for it | CONFIRMED for the repo; Railway setting UNKNOWN |
| Is there a preview? | None in the CI workflow or `render.yaml` | CONFIRMED for the repo |
| What is `render.yaml`? | A Render demo blueprint that also deploys `main` automatically. If someone activated it on the live database, two servers would run | CONFIRMED file; use UNKNOWN |

**A safe release order:** back up → apply additive migrations by hand → push → check `/readyz` and the first sync run.

## 3. Module dependency map

From `C/context-map.ts`, enforced by `apps/api/tests/context-map.test.ts`. Every context may also use `platform` and `infrastructure`; those arrows are left out.

```mermaid
flowchart LR
  sales --> automation & finance & integration & inventory & support
  inventory --> analytics & catalog
  fulfillment --> analytics & finance & integration & inventory & sales
  finance --> sales
  customers --> analytics & fulfillment
  support --> finance
  analytics --> customers & finance & integration
  automation --> customers & integration
  integration --> finance & fulfillment & inventory & sales
  platform --> integration & inventory
  manufacturing
```

**What the test checks:** every folder is listed, only allowed imports exist, and unused arrows are removed.
**What it does not check:** SQL. Many modules read another context's tables directly. The map shows import coupling, not data coupling.

- There are loops: sales ↔ finance, sales ↔ integration, fulfillment ↔ integration. The shared kernel also uses `integration` and `inventory`.
- Finance, analytics, automation, customers and platform may not import `fulfillment`, except customers. So a shared courier rule cannot live in `fulfillment` code.

## 4. Main data flows

### 4.1 Shopify order import

```mermaid
sequenceDiagram
  participant S as Shopify
  participant B as order-backfill.ts
  participant I as ShopifyService
  participant Y as order-sync.ts applyPull
  participant D as Postgres
  B->>S: orders changed since last mark, or older history
  S-->>B: page with status, tracking, money
  alt new order
    B->>I: importPayload
    I->>D: order (pending), lines, payment, import row
  else known order
    B->>I: refreshImported (address, items)
  end
  B->>Y: applyPull(Shopify state)
  Y->>D: save tracking number and company on shopify_order_imports
  Y->>D: orders.updateStatus: BYPASSES the lifecycle service
  Y->>D: release reserved stock (separate transaction)
  Note over Y,D: No shipments row is created from the tracking number
```

### 4.2 A person's edit to Shopify

```mermaid
sequenceDiagram
  participant P as Person
  participant A as API
  participant D as Postgres
  participant E as pending-writes.ts
  participant S as Shopify
  P->>A: change status, address, items, stock or cost
  A->>D: save as that person
  D->>D: trigger adds a row to shopify_pending_writes
  A-->>P: done
  Note over A,E: sync starts about 20 s later
  E->>S: send inside asPersonEdit, through the write guard
  alt refused
    E->>D: retry later; failed after 5 tries, shown on Health
  else accepted
    E->>D: succeeded or skipped
  end
```

Product saves differ: they are sent at once and queued only if that fails.

### 4.3 Bosta sync

```mermaid
sequenceDiagram
  participant T as Timer or sync step
  participant B as BostaService
  participant X as Bosta
  participant L as Order lifecycle
  participant D as Postgres
  T->>B: sync, one at a time per business
  B->>X: search, newest 4 pages, then older pages
  loop each delivery
    B->>D: match by shipment tracking, then reference, then phone within 14 days
    Note over B,D: The tracking saved from Shopify is never checked
    B->>D: create shipment, add event
    B->>L: walk the order step by step
    L->>D: status and stock
  end
  B->>D: save history_page and history_done
```

### 4.4 Courier statement

```mermaid
sequenceDiagram
  participant P as Finance person
  participant S as SettlementService
  participant D as Postgres
  P->>S: upload statement
  S->>S: refuse if any row is unreadable
  S->>D: match by shipment tracking, then Shopify tracking, then order number
  alt repeated or added cash
    S-->>P: ask: skip or count
  end
  S->>D: save file and lines
  S->>D: recompute collected_minor
  D->>D: trigger sets pending, partially_collected or collected
  Note over D: Cash the courier REPORTS. The transfer to the business is not recorded
```

The statement import already matches on the Shopify tracking number (`C/finance/settlements/service.ts:582-592`), and refuses to choose when several orders match. **Bosta matching should follow the same rule.**

## 5. Who changes an order's status outside the lifecycle service

The normal path is `OrderLifecycleService.transition` (`C/sales/orders/lifecycle-service.ts`). It checks the move is allowed, requires a shipment for `label_created`, saves the status, then releases stock (cancelled) or takes it off the shelf (shipped).

**These use it:** the order page (`C/sales/orders/routes.ts:54`), COD confirmation (`C/sales/confirmations/service.ts:299,302`), Bosta (`BO/service.ts:331,334,622`) and the generic carrier path (`C/fulfillment/shipments/service.ts:159`).

**These do not:**

| # | Path | Changes to | What it skips | Priority |
| --- | --- | --- | --- | --- |
| B1 | Shopify pull, `SH/order-sync.ts:191` | shipped, delivered, returned_to_sender, cancelled | Allowed-move check, so `pending` → `delivered` is possible. Steps in between are not recorded as implied. No proof of a parcel. Stock is released, not shipped out: on purpose, because Shopify's own stock arrives in the stock step. No audit entry | **P0** (feeds the cash figure) |
| B2 | Merge a duplicate, `C/sales/orders/duplicate-detection-service.ts:134` | cancelled | **Does not release reserved stock.** It checks the move. A validated order merged as a duplicate keeps its stock held | **P1** |
| B3 | Reconciliation, `C/finance/reconciliation/reconciler-service.ts:48` and `:107` | Creates an order in **any status text the caller sends** | Everything: no lines, payment, address or timeline. It attaches the order to **whichever customer comes first**. Open to `orders:write`; no use found in the console, MCP or n8n files | **P1** |
| B4 | Validation, `C/sales/orders/validation-service.ts:82,96` | validated, on_hold | Correct in design: the lifecycle sends this step here. But stock is reserved **before** the move is checked, so validating an order that cannot be validated reserves stock and then fails | **P1** |
| B5 | Old carrier fallback, `C/fulfillment/shipments/service.ts:170` | shipped | Not reachable in production: no `orderStore` is wired (`wiring.ts:330-349`) | P3 |

More on these:

- **What B1 does not skip.** `PgOrderStore.updateStatus` (`C/sales/orders/pg-store.ts:657-722`) still locks the row, ignores a repeat, closes old validation problems and writes the timeline.
- **B5 has a side effect.** The guard at `shipments/service.ts:145` needs `orderStore`, so a carrier webhook **never moves the order** at all today. It updates only the shipment. Bosta's own webhook is not affected.
- **MCP cancel changes nothing.** The `cancel_order` tool calls `POST /v1/orders/:id/cancel` (`apps/mcp/src/client.ts:251-256`), and the API has no such route. It fails instead of cancelling (P2).
- **The database does not help.** `orders.status` is plain text with no allowed-values check (`20261119000100_operix_base_schema.sql:607`).

### Two weaknesses inside the shared path

- **Status and stock are saved separately (P1, CONFIRMED).** `lifecycle-service.ts:106-115` and `order-sync.ts:191-198` commit the status, then change stock. If the server stops in between, the order is cancelled but its stock stays held. A retry does not fix it: the lifecycle refuses the repeat, and the Shopify pull sees nothing to do.
- **The move is checked before the lock (P2, CONFIRMED).** The lifecycle reads the status, checks it, then saves. `updateStatus` locks the row but does not check again. Two people acting at once can make a move that is not allowed.

### What to do with B1

Do not simply call `transition()`. Three things would break: Shopify may legitimately jump several steps; `label_created` requires a shipment; and `shipped` would take stock off the shelf that Shopify already took off.

Add one method to the same service, for example `recordExternal(...)`, which:

1. allows only forward moves, using the existing `pullDecision` rules;
2. records the source and the real time;
3. handles stock by an explicit choice (`release` for Shopify);
4. saves status and stock together.

Move B1 and B2 onto that service. The tracking number then becomes a **shipment link or an "unverified" mark**, never proof by itself.

## 6. One definition of "the order is with the courier"

### 6.1 The problem

| Meaning in use | Where |
| --- | --- |
| `shipped`, `out_for_delivery` | Fulfilment board and clocks, console stages |
| `label_created`, `shipped` (out for delivery shown apart) | Money page |
| `label_created`, `shipped`, `out_for_delivery` | "Orders without a delivery" list |

A printed label is not a parcel with the courier. So today's Money figure can include parcels still in the warehouse.

Some ended parcels also stay "with the courier". When Bosta says lost, damaged, terminated or cancelled, the order is deliberately left alone (`BO/status.ts:35-50`), so it stays `shipped` with no end.

### 6.2 Where it should live

**Part 1: the status list, in `packages/domain/src/order-stages.ts` (new file, next to the state machine).** Every API context may use this package, and it already holds a list of this kind (`RETURNABLE_STATES`).

- `WITH_COURIER_STATES = ["shipped", "out_for_delivery"]`
- `AWAITING_PICKUP_STATES = ["label_created"]`
- `stageOf(status)`, typed so that a new status without a stage fails the type check
- `sqlStates(list)`, which turns a fixed list into SQL text

**Part 2: the proof, as one database view `order_courier_state` (additive migration).** A status alone cannot say whether a parcel exists. The view joins the order to its newest shipment.

| `courier_state` | Meaning | Count in "with courier" cash? |
| --- | --- | --- |
| `awaiting_pickup` | Label made, not picked up | No; show apart |
| `with_courier` | Status says so **and** a live shipment exists | **Yes** |
| `unverified` | Status says so, but there is no shipment | No; show apart, with its amount |
| `ended_at_courier` | Status says so, but the shipment is delivered, returned, cancelled or lost | No; needs a person |

With today's data the 71 orders become `unverified`: 74,715 EGP *(brief)* moves out of "with courier" and stays visible.

Why a view:

- The readers sit in contexts that may not import each other. A view needs no new arrow in the map.
- It must be created with `security_invoker = true`, so row security still applies. This would be the first view in the schema.
- `shipments` can be read with `shipments:read` or `orders:read`, so a hidden shipment should not look "unverified" to someone who can see the order (`20261119000200_operix_rbac.sql:435`). A test must prove this for each role.

Rejected: a new stored column (it can drift), a copy in each context (today's problem), and code inside `fulfillment` (finance and analytics may not import it).

The console does not depend on `@saturn/domain`. For this release, keep its list and add a test that compares it with the domain list. Later, send the stage from the API.

### 6.3 Every reader

"Use" says what each should move to: **V** = the view, **L** = the shared list, **–** = leave as it is.

**A. Order status: decides "with the courier"**

| Reader | Line | What it shows | Use |
| --- | --- | --- | --- |
| Money: cash position | `C/finance/finance/service.ts:273-276` | "Out for delivery" and "With the courier" cash. Uses the full amount, not what is still outstanding | **V** |
| Orders without a delivery | `BO/service.ts:826` | Matching list on the shipping page | **V** |
| Fulfilment clocks | `C/fulfillment/fulfillment/service.ts:120`, `:129` | "Deliver" stage, lateness | **V** |
| Orders board | `C/fulfillment/fulfillment/service.ts:203` | "Shipping" lane | L, with an unverified badge |
| Returns: may a return start? | `packages/domain/src/order-state-machine.ts:29-34` | Order page button, returns service (`C/fulfillment/returns/service.ts:148`) | L |
| Shopify push | `SH/order-sync.ts:113`, `:249` | What to send to Shopify | L |
| Shopify pull | `SH/order-sync.ts:104`, `:122`, `:197` | Writes `shipped` | Section 5 |
| Bosta status map | `BO/status.ts:37-42`, `:57-58` | Writes the statuses | – |
| Lifecycle | `C/sales/orders/lifecycle-service.ts:112` | Takes stock off the shelf | – |
| Console stages | `W/lib/orders/stages.ts:15` | Order tabs and both dashboard stage panels | L |
| Console progress bar | `W/pages/orders/OrderProgress.tsx:8` | "Shipped" step | L |
| Console open stages | `W/pages/dashboard/DashboardPanels.tsx:22`, `SalesOverview.tsx:270` | Counts shipping as open | – (follows stages) |
| Console status labels | `W/components/ui/StatusPill.tsx:15-16`, `:69-77` | Colour and words | – |
| Public tracking page | `W/pages/tracking/TrackPage.tsx:22-23` | **Tells a customer "On the way"** from the raw status (`C/fulfillment/tracking/routes.ts:35`) | **V** |

**B. Order status by exclusion: "still open" includes orders with the courier**

| Reader | Line | Effect | Use |
| --- | --- | --- | --- |
| Report: stuck orders | `C/analytics/report-library/catalogue.ts:169` | Old shipped orders listed as stuck | L; show courier state |
| Customer insights: open orders | `C/customers/customer-insights/service.ts:86` | Counted as open | L |
| Performance: COD still to collect | `C/platform/observability/module-analytics.ts:151-161` | Includes **every** order not cancelled or refused, even `pending`. A different figure from Money | L; rename or align |
| Orders board filter | `C/fulfillment/fulfillment/service.ts:189` | Keeps them on the board | L |
| Product sales | `C/catalog/catalog/sales.ts:18` | Counts all but cancelled and refused as sold | – |

**C. The moment an order became `shipped` or `out_for_delivery` (timeline)**

| Reader | Line | Effect |
| --- | --- | --- |
| Morning digest | `C/analytics/digest/service.ts:133` | "Shipped yesterday". Uses the event's real time, so an old import does not count as yesterday |
| Report: delivery speed | `C/analytics/report-library/catalogue.ts:187` | Hours to ship |
| Fulfilment clocks | `C/fulfillment/fulfillment/service.ts:105` | Shipped time |
| Customer messages | `C/automation/recipes/service.ts:16-17`, `:190-194` | **Sends "your order shipped" or "have cash ready"** for events of the last 24 h. Off by default |
| Message templates | `C/automation/notifications/templates.ts:19`, `:24` | Template names |
| Customer history | `C/customers/customers/timeline.ts:39` | Shows each step |

These read history, not the present state. Leave them on `order_events`. The customer messages should also require a live shipment.

**D. Counts by raw status (no list, but show `shipped`)**

`C/sales/orders/pg-store.ts:261`, `:395`, `:459-470` (list and summary) · `C/analytics/reports/service.ts:36` (daily report, also MCP `generate_daily_report`) · `C/platform/observability/module-analytics.ts:94` · `C/analytics/exports/service.ts:45` · `C/automation/playbooks/service.ts:161` · MCP `search_orders` and `get_order`, which pass on the API's status (`apps/mcp/src/client.ts:168`).

**E. KPI that names the status**

`C/analytics/kpis/service.ts:64`, `orders_confirmed`: lists `shipped` but leaves out `label_created`, `out_for_delivery` and `closed`. An order **drops out of the count while it is out for delivery**. Use L. P2.

**F. Shipment status (the parcel, not the order)**

| Reader | Line | Note |
| --- | --- | --- |
| KPI "on time" | `C/analytics/kpis/service.ts:128` | **Wrong.** Looks for shipment status `shipped`, which does not exist. Misses `carrier_accepted`, `arrived_hub` and `out_for_delivery` |
| Performance: in transit | `C/platform/observability/module-analytics.ts:395` | Correct list |
| Delivery analytics | `C/fulfillment/delivery-analytics/service.ts:71`, `:81` | Handover time, attempts |
| Repeated failed delivery | `C/fulfillment/delivery-analytics/exception-routing.ts:51` | Counts attempts |
| Bosta refresh | `BO/service.ts:123-128`, `:935-943` | Which parcels to ask about again |
| Bosta final states | `BO/status.ts:96-101` | Second copy of the list above |
| Courier scorecard | `C/analytics/scorecards/service.ts:281-283` | Delivered and problem parcels |
| Customer automations | `C/customers/crm/service.ts:502` | Delivery problems |

Put `IN_TRANSIT_STATUSES` and `FINAL_STATUSES` next to `CarrierStatus` in `packages/integrations/src/shipping.ts`.

**Not readers:** `shipped` in `C/inventory/suppliers/service.ts` and `W/lib/api/purchasing.ts` is a purchase order. "Courier owes you" (`orderHandedOver`, `C/finance/payments/collection-sql.ts:26`) means **delivered**, not with the courier; it is already shared and correct. No SQL function, trigger or view in the migrations names either status.

## 7. Weaknesses, ranked

| ID | Pri | Finding | Label | Fix | Tests |
| --- | --- | --- | --- | --- | --- |
| W1 | P0 | "With courier" cash has no proof behind it, and has three meanings (section 6) | CONFIRMED | Shared list and view; Money shows verified and unverified apart | Each state; each role; two shipments; lost parcel |
| W2 | P0 | Shopify pull writes status outside the lifecycle (B1) | CONFIRMED | `recordExternal` in the lifecycle service | Every state pair; repeat; crash between status and stock |
| W3 | P0 | Bosta history is marked finished when paging repeats | CONFIRMED | Record "could not read older deliveries" as its own state; do not set `history_done`; reset it once by migration | Same page twice stays unfinished and is visible |
| W4 | P0 | Bosta never matches on the tracking number saved from Shopify | CONFIRMED | Add it after the shipment match; refuse when several orders match | One, none, several; wrong business |
| W5 | P1 | Status and stock saved separately | CONFIRMED | One transaction, as the QA branch's release function starts to do | Failure after the status save |
| W6 | P1 | Merging a duplicate keeps stock held (B2) | CONFIRMED | Use the lifecycle service | Validated duplicate merged; stock is free |
| W7 | P1 | Reconciliation can create an empty order for the wrong customer (B3) | CONFIRMED | Switch off both write routes; keep the comparison | Unknown order is reported, not created |
| W8 | P1 | Validation reserves stock before checking the move (B4); a refused payment method also leaves the reservation | CONFIRMED | Check the move first; release on every refusal | Validate a shipped order: nothing reserved |
| W9 | P1 | A Bosta update for a `pending` order moves nothing and says nothing: `pathTo` finds no route (`BO/status.ts:69-93`) | CONFIRMED | Open an exception, "courier has a parcel for an unconfirmed order" | Pending order with a picked-up parcel |
| W10 | P1 | Lost, damaged or cancelled parcels leave the order "with courier" forever | CONFIRMED | `ended_at_courier` in the view, plus an exception | State 100, 101, 48 |
| W11 | P1 | No preview, and `main` is production | CONFIRMED for the repo | Create a second Railway service with its own database and with Shopify and Bosta unlinked (owner's decision) | Smoke test |
| W12 | P2 | Health cannot say "no webhook ever arrived", or that Bosta paging is stuck | CONFIRMED | Use the stored last-received time; add a warning | Linked for 7 days, none received |
| W13 | P2 | KPI lists are wrong (sections 6.3 E and F) | CONFIRMED | Shared lists | One order in each status |
| W14 | P2 | The move is checked before the lock | CONFIRMED | Check again inside the lock | Two at once |
| W15 | P2 | Outbound webhooks can be set up but never send | CONFIRMED | Hide the feature or connect it | Subscribe, change, receive |
| W16 | P3 | Unused parts: outbox worker, dead-letter queue, old carrier fallback | CONFIRMED | Remove, or connect when a consumer exists | – |
| W18 | P2 | The MCP client calls order cancel and refund routes that do not exist (`apps/mcp/src/client.ts:244-256`) | CONFIRMED by reading, not run | Point cancel at `POST /v1/orders/:id/transition` with `cancelled`; remove refund or build its route | Each MCP tool path exists in the API |
| W17 | P3 | The console lists 3 order statuses the server never uses (`picking`, `carrier_accepted`, `returned`) | CONFIRMED | Remove with the shared list | List comparison |

W5 and W8 are partly eased by `fix/qa-e2e-20261228`: it releases an order's stock in one transaction, and it expires reservations made by hand. It does not join status and stock, and it leaves order reservations out of the expiry job on purpose. So stock held by mistake for an order (W5, W6, W8) is never freed by itself, with or without that branch.

## 8. Strengths to keep

- Shopify and Bosta stay the source of truth. The write guard refuses every store change that is not a person's edit.
- The edit queue is filled by database triggers, so an edit cannot be saved and forgotten.
- One sync per business, with a real database lock and correct handling of a server that stops mid-run.
- Row security with a session user, plus route checks.
- Tests that enforce structure: context map, audit coverage, data-flow gaps that may only shrink.
- Migrations are checked by hash and never edited.
- Bosta parcel creation is protected against duplicates (`shipment_requests` and a lock per order).
- The new COD design: statement lines are the evidence and the payment status is derived from them.
- Timeline events with source, real time and an "implied" mark.

## 9. Target architecture

Keep one program and one database. No message broker, no new services, no second integration engine.

| Domain | Decision | Owner module | What to do |
| --- | --- | --- | --- |
| Commerce core | **Keep, tighten** | `sales/orders`, `catalog` | One door for status changes; status and stock together |
| Fulfilment and logistics | **Extend** | `fulfillment/shipments`, `BO/` | Shipment is the proof of a parcel; courier state; exceptions for lost parcels |
| Returns inspection | **Extend** | `fulfillment/returns` | Received → inspected → decision, with split quantities. Only sellable goes to stock |
| Inventory | **Keep** | `inventory/stock` | The movement ledger stays the only way to change stock |
| Finance and settlement | **Extend** | `finance/settlements`, `finance/payments` | Delivery, customer collection and courier transfer as three facts. **The transfer record is missing** |
| Procurement | **Keep** | `inventory/purchase-orders`, `suppliers`, `receiving` | No separate context needed now |
| Integration platform | **Extend** | `integration/sync`, `webhook-inbox`, `health` | Honest checkpoints; webhook arrival check; one matching rule |
| BI and reports | **Extend lightly** | `analytics` | Shared definitions first. No warehouse |
| Administration | **Keep** | `platform` | Preview environment and release steps are missing |
| Manufacturing | **Keep** | `manufacturing` | Outside this programme |

**Avoid for now:** folder rewrites inside modules, event-driven rewrites, a general workflow engine, microservices, multi-store tables.

### Order of work

1. **This release:** W1, W2, W3, W4, W6, W7, W9 and W10. They share one subject: the order's courier state must be true.
2. **Soon after:** W5, W8, W11, W12, W13, W14.
3. **Later:** W15 to W18; courier transfer records; the stage sent by the API.

Migrations for step 1: the `order_courier_state` view, and a one-time reset of `history_done`. Both are additive. The view must be live before the code that reads it. **Reset `history_done` only after the paging fix is deployed**, or the old code sets it again.

## 10. Stale claims in existing documents

| Document | Claim | Now |
| --- | --- | --- |
| `data-flow.md` §1 | Tenant set with `app.tenant_id`; modules at `apps/api/src/<domain>` | `withOrg` with the user's claims; modules under `contexts/` |
| `data-flow.md` §2 | Events go outbox → pg-boss → worker → webhooks and notifications | The worker is never started and outbound webhooks are never queued |
| `data-flow.md` §3, §5 | Bosta webhook has no duplicate check | It does, through the inbox |
| `data-flow.md` §4 | 78 tables, 94 POST routes, 2 outbox call sites | About 130 tables; POST routes not recounted; outbox is written in 2 files, 3 places |
| `ddd.md` §2 | Integration modules: integrations, connections, webhooks, sync | Also `webhook-inbox` and `health` |
| `ddd.md` §3 | Orders are numbered `OP-1xxxx`; an imported one also carries Shopify's name | An imported order uses Shopify's number; the old one is in `previous_order_number` |
| `ddd.md` §4 | Prefer a domain event (the outbox) | Nothing consumes outbox events |
| `rbac-schema.md` | Draft, not applied to any database; purchasing and shipping out of scope | It is the base of the live schema, with both |
| `SATURN_DATA_OWNERSHIP_MATRIX.md` | Order status is owned by SATURN; Shopify changes become notes or events | The Shopify pull **changes the status** |
| Same | "COD collected" is owned by Bosta | It comes from imported statements (`payments.collected_minor`) |
| `SATURN_DATA_ARCHITECTURE.md` §1 | Everything retried is idempotent | Not status and stock (W5) |
| `SATURN_CURRENT_ARCHITECTURE_AUDIT.md` §2 | Webhooks not deduplicated; no Shopify throttling; no protection on Bosta create | Its own findings table marks these fixed. The matrix is history |
| `SATURN_IMPLEMENTATION_ROADMAP.md` | "Not merged, not deployed" | Its three migrations are followed by later live work, and project notes say live since 2026-12-17 |
| `shopify-app-lifecycle.md` §8 | Live link is je-x-store as of 2026-12-19 | A dated record. The live link has changed since, according to project notes |
| `hosting.md` §2 | App host in progress; Bosta not connected; test store | Live on Railway with a real store and Bosta linked *(brief)* |
| `CLAUDE.md` (sync order) | Ends at deliveries | A ninth step, order-history, comes last |

`integration-health-center.md` is accurate, including its note that nothing writes to the dead-letter queue. `SATURN_CANONICAL_DATA_MODEL.md` and `SATURN_ENTITY_MAPPING.md` were read; no wrong statement was found, but not every field was checked.

## 11. Not checked

- Anything live: Railway settings, environment variables, webhook registrations, Bosta's dashboard, table contents.
- Why Bosta returns the same page every time. The code sends `pageNumber` and `pageSize` (`BO/client.ts:261-269`); whether those are the right names was not verified.
- Tests were not run, and none of the proposed SQL or code was written or tried.
- Screens were read only where they name a stage. Manufacturing, support and leads were not reviewed.
- The product sync was not re-read; the live fix `12933ba301` changes it.
