<div align="center">

<img src="saturn/apps/web/public/favicon.svg" width="96" alt="SATURN logo" />

# SATURN

**The Commerce Operating System — Your Business. In Perfect Orbit.**

**ساترن — نظام تشغيل التجارة**

[![SATURN CI](https://github.com/ahmedmohamedtahaa2001/EcommerceERP/actions/workflows/saturn-ci.yml/badge.svg)](https://github.com/ahmedmohamedtahaa2001/EcommerceERP/actions/workflows/saturn-ci.yml)

[Why SATURN](#1-why-saturn) · [Quick start](#3-quick-start) · [Modules](#5-modules--features) · [Shopify two-way sync](#6-shopify-two-way-sync) · [Money & profit](#7-money-profit--cod) · [Sync engine](#8-the-sync-engine--live-updates) · [Tech stack](#11-tech-stack) · [Daily use](#13-how-to-use-it-day-to-day) · [Configuration](#14-configuration) · [Development](#15-development)

</div>

---

## Contents

1. [Why SATURN](#1-why-saturn)
2. [What it does, at a glance](#2-what-it-does-at-a-glance)
3. [Quick start](#3-quick-start)
4. [Test users](#4-test-users)
5. [Modules & features](#5-modules--features)
6. [Shopify two-way sync](#6-shopify-two-way-sync)
7. [Money, profit & COD](#7-money-profit--cod)
8. [The sync engine & live updates](#8-the-sync-engine--live-updates)
9. [Notifications, errors & reliability](#9-notifications-errors--reliability)
10. [Security, roles & the audit trail](#10-security-roles--the-audit-trail)
11. [Tech stack](#11-tech-stack)
12. [Architecture & repository layout](#12-architecture--repository-layout)
13. [How to use it day to day](#13-how-to-use-it-day-to-day)
14. [Configuration](#14-configuration)
15. [Development](#15-development)
16. [API](#16-api)
17. [Integrations & tools](#17-integrations--tools)
18. [Known limits & roadmap](#18-known-limits--roadmap)
19. [Troubleshooting](#19-troubleshooting)
20. [Brand & license](#20-brand--license)

---

## 1. Why SATURN

A typical Egyptian online store runs on disconnected tools:
- Shopify holds the orders.
- Bosta handles delivery.
- A spreadsheet tracks stock.
- Another spreadsheet tracks product costs.
- WhatsApp handles customer service.
- Bosta's statements hold the cash-on-delivery money.

The owner connects them all by hand, and still can't answer *"how much did I actually make this week?"*

**SATURN is the single system behind the store.** It connects those tools, runs the daily operation, and shows the real numbers.

| Business problem | How SATURN helps |
|---|---|
| Orders, stock and customers drift apart between Shopify and the warehouse | A **two-way sync** keeps products, costs, stock, orders, order status and customers identical in SATURN and Shopify. It runs every hour, after every change, and when you press the sync button. |
| "Revenue" isn't profit | **Profit per order** = revenue − refunds − product cost − courier fees − COD commission, using real courier statements where imported and your estimates otherwise. |
| COD cash goes missing between courier and bank | **COD reconciliation** imports the courier's statement and flags every delivered order that's **unpaid** or **paid short**, with how long it has waited. |
| The warehouse works from memory and paper | Pick queues, batches, **phone-camera barcode scanning**, packing photos, courier handover and per-worker metrics. |
| Customer service has no context | Tickets linked to the customer and order, saved replies, assignment, SLA deadlines, and a full **customer timeline**. |
| Nobody knows what needs doing today | A **"Needs attention today"** panel lists late orders, stock about to run out, failed deliveries, unanswered tickets, unpaid COD and sync problems. |
| A team works on the same data | Every screen updates **live** when anyone changes something, every change is **recorded with who did it**, and access is controlled per **role and per warehouse**. |
| Arabic and English staff | The whole console works in **English and Arabic** (full right-to-left layout), switchable per user. |

## 2. What it does, at a glance

- **47 console pages** in **9 areas**, all bilingual.
- **287 API endpoints**, documented as OpenAPI.
- **Two-way Shopify sync:** products, costs, stock, orders, order status, order history and customers.
- **Bosta integration:** shipments, tracking, delivery status, COD statements.
- **Real-time** multi-user updates.
- **Role-based access** (8 roles) enforced in the API **and** in the database (row-level security).
- **Complete audit trail** of every change.
- An **MCP server**, so AI agents can operate SATURN within the same permissions.

## 3. Quick start

**You need:** Node.js 20+, pnpm 10 (`corepack enable pnpm`) and Docker Desktop.

```sh
git clone https://github.com/ahmedmohamedtahaa2001/EcommerceERP.git
cd EcommerceERP/saturn
./start.sh
```

`start.sh` does everything:
1. Starts Docker Desktop if it isn't running.
2. Installs dependencies and creates `.env` from `.env.example`.
3. Starts PostgreSQL, Redis and Mailpit.
4. Applies the database migrations.
5. Creates the demo owner.
6. Runs the API (`:3001`) and the console (`:5173`).
7. Opens **http://localhost:5173**.

Press **Ctrl+C** to stop. The step-by-step manual setup is in [`saturn/RUNNING.md`](saturn/RUNNING.md).

**Why Docker?** Docker runs only the three supporting services; SATURN itself runs directly on your machine.

| Service | Port | Purpose |
|---|---|---|
| PostgreSQL 16 | 5432 | All business data |
| Redis 7 | 6379 | Sign-in sessions, rate limits |
| Mailpit | 1025 / [8025](http://localhost:8025) | Catches outgoing email locally |

## 4. Test users

| Role | Email | Password |
|---|---|---|
| Owner (full access) | `owner@saturn.local` | `saturn-demo-password` |
| Manager | `manager@saturn.local` | `saturn-manager-password` (only if you created it: Team page) |

Add more people from **Administration → Team**. Never put production passwords in documentation.

## 5. Modules & features

### Operations
| Page | What you can do |
|---|---|
| **Dashboard** | "Needs attention today" panel, setup checklist, queues to confirm, ship and resolve, key numbers. |
| **Orders** | Search and filter all orders. **Bulk actions**: validate (against a chosen warehouse), confirm, allocate, put on hold, cancel. Each order follows the normal rules; invalid ones are skipped and counted. |
| **Order page** | Customer, address, lines and totals, the **profit card**, **warehouse progress** (batched → picked → packed → handed over, with the packing photo), shipping and tracking, the status timeline, **Open a ticket**. |
| **Confirmations** | COD confirmation queue (call or WhatsApp outcomes). |
| **Alerts** | Thresholds and automation alerts. |
| **Quotations · Approvals** | B2B quotes, and approvals above set limits. |
| **Fulfillment analytics · Performance** | Bottlenecks per stage, live floor view, API and worker performance. |
| **To ship · Delivery** | Courier queue, delivery tracking. |
| **Leads** | Lead capture and scoring. |
| **Warehouse** | Queue of orders on the floor. Check orders to create a **pick batch**, record picks, **Pack** with barcode scan (keyboard, USB scanner or **phone camera**) and a **packing photo** (camera or file), courier handover, per-worker results. |
| **Returns · Exceptions** | Returns, refunds and exchanges. Problems that need a person, including a **Shopify cancellation after dispatch**. |

### Inventory
**Availability** (per SKU and location) · **Stock movements** (full ledger) · **Adjustments** (with reason, confirmation and **Undo**) · **Transfers** · **Reservations** · **Locations** (including your Shopify locations) · **Purchasing & receiving**.

### Catalog
**Products** (variants, bundles, statuses) · **Product import** (CSV) · **Bulk changes**.

### Customers
| Page | What you can do |
|---|---|
| **Customers** | Summary cards (total, ordered, repeat, new this month) and a list with **orders, total spent, last order** per customer. |
| **Customer page** | Details (editable, with **Undo**), addresses, orders, and the **customer timeline** (orders, every status change, tickets, returns, refunds). |
| **Customer lifecycle** | Segments and insights. |
| **Customer service** | Tickets by SLA, **search**, **assign to me / a teammate**, **saved replies** filled in for the order, internal notes, status and priority with **Undo**, new tickets **linked to customer and order**, metrics (first response, resolution, first-contact resolution). |

### Money
| Page | What you can do |
|---|---|
| **Money & profit** | The money chain, cash position, profit by product and governorate, and **profit per order** (filter to orders losing money). |
| **Costs** | **Import product costs (CSV)**, **fee estimates** (shipping per parcel, COD %), business costs per month, unit costs per variant. |
| **COD reconciliation** | Import the courier statement. Expected vs paid per delivered COD order, courier fees, **unpaid** and **short** orders, and statement lines that match no order. |

### Analytics & data
**Analytics** · **Automatic messages** (recipes) · **Morning report** (WhatsApp, Telegram, email; preview in the report's language) · **Report library** · **Reports** · **Export data** (CSV).

### Administration
**Audit log** · **API keys** · **Team** (roles, warehouse access) · **Settings** · **Integrations** (Shopify, Bosta, one **Sync everything now** button) · **Credentials & API keys** (encrypted) · **Agents** (AI).

### On every page
- **Floating sync button:** live status, each step's result, the next automatic sync, and Sync now.
- **Live updates and notices** for teammates' changes.
- **Offline banner.**
- **Command palette** (⌘K).
- **Language switch** (English ⇄ العربية).

## 6. Shopify two-way sync

Every sync runs these steps in a fixed order. Each step relies on the one before it, and a step that fails doesn't stop the others.

| # | Step | From Shopify → SATURN | From SATURN → Shopify |
|---|---|---|---|
| 1 | **Products** | New and changed products and variants (SKU links) | Product changes made in SATURN |
| 2 | **Costs** | "Cost per item" | Costs entered or imported in SATURN |
| 3 | **Customers** | All customers, including those who never ordered. Matched by phone, then email. | New SATURN customers; name, email and phone edits |
| 4 | **Orders** | New orders (also live by webhook), with **history**: cancelled, fulfilled, delivered, refunds, tracking. Incremental: only orders changed since the last pull. | — |
| 5 | **Order status** | — | **Cancel**, **fulfil with tracking** (e.g. Bosta number) and **mark delivered** in Shopify |
| 6 | **Stock** | Stock changes per Shopify location | Stock changes made in SATURN |
| 7 | **Deliveries** | Bosta delivery statuses | — |

**How conflicts are resolved:**
- **Stock: three-way merge.** For each item and location, SATURN keeps the quantity both sides last agreed on. It applies *both* sides' changes since then (`merged = agreed + Δ Shopify + Δ SATURN`), so a sale in Shopify and a recount in SATURN in the same hour both count.
  - It compares **on-hand** stock, not "available", so an open order isn't counted twice.
  - Writes to Shopify are conditional (`compareQuantity`): a change made in Shopify a moment earlier is never overwritten, and that item is merged again on the next sync.
  - When SATURN fulfils an order, the shared baseline drops by the same units, so one parcel isn't subtracted twice.
  - Oversold items (negative on-hand in Shopify) are handled without creating phantom stock.
- **Costs and customers:** whichever side changed since the last sync wins. If both changed, **SATURN wins**, because its change is recorded with who made it.
- **Order status only moves forward.** A Shopify cancellation is applied while the order can still be cancelled. After dispatch it becomes an **exception** for a person. Nothing is ever sent back to where it came from.

**What the Shopify app needs:**
- Scopes for products, inventory, orders, fulfillments and customers.
- **Protected customer data** access (name, email, phone, address), set in the Shopify Dev Dashboard.
- Webhooks need a public URL. Locally, use a tunnel (`cloudflared tunnel --url http://localhost:5173`).

## 7. Money, profit & COD

**Profit per order** = revenue − refunds − product cost − courier fees − COD commission. Each part comes from:

| Part | Source |
|---|---|
| Revenue | The order total |
| Refunds | SATURN refunds or Shopify refunds, whichever is larger |
| Product cost | The cost recorded on the order line, else the cost on the order date, else the latest cost. Orders with missing costs are flagged. |
| Courier fees and COD commission | The courier statement (actual), else your estimates (marked with an asterisk) |
| Refused at the door | Earns nothing, but still costs the trip |

**COD reconciliation** reads courier statement CSVs:
- **Formats:** the courier's own export (tracking, COD, shipping fees, COD fees, return fees; English or Arabic headers; amounts in pounds; quoted thousands such as `"1,250.50"`) and SATURN's simple format.
- **Matching:** by SATURN shipment tracking → Shopify fulfilment tracking → order number.
- **Repeat imports:** importing the same file twice changes nothing.
- **Result:** every delivered COD order is marked **Paid**, **Short**, **Overpaid** or **Not paid (n days)**, with totals for expected, paid, fees and net.

## 8. The sync engine & live updates

**One sync, three triggers:**
- the **floating button**;
- **every hour** (`SYNC_INTERVAL_MINUTES`);
- **about 20 seconds after a change** to products, stock, orders, locations, customers, returns or purchasing. A burst of changes becomes one sync, and a change during a sync schedules exactly one follow-up.

**How it stays safe and correct:**
- **One sync at a time per business**, across all API servers (a Postgres advisory lock). Pressing the button during a sync joins it.
- **Every run is stored** (`sync_runs`) with its trigger, who started it, each step's result and its duration, and it's audited.
- **Live consoles:**
  - Every change (by a user or a webhook) is broadcast through **Postgres LISTEN/NOTIFY**, so it reaches users on any API server.
  - It's streamed to each open console over an authenticated event stream (the token is never put in a URL).
  - Each console re-fetches only what's on screen, at most once every 1.5 s.

## 9. Notifications, errors & reliability

| You do / it happens | You see |
|---|---|
| A change succeeds | A specific message ("Ticket assigned"), or "Changes saved". Never two. |
| A change fails | The reason in your language, plus a **reference code** for server errors |
| A reversible change | An **Undo** button on the toast (stock adjustments, ticket status and priority, customer edits) |
| A teammate changes something | "Sara Manager updated tickets"; new Shopify orders; courier updates; syncs finished or with problems |
| Data fails to load | An error box with **Retry** and a reference, never an empty list |
| A page crashes | An error screen **inside the layout** with a reference code, Try again, Go to dashboard, and **Report this problem**. Reported automatically. |
| A new version was deployed | "SATURN was updated — reload to continue" |
| The connection drops | An offline banner |

Crashes and reports are stored in the audit log (`client.crashed`, `client.problem_reported`) with person, page and reference.

## 10. Security, roles & the audit trail

- **Roles:** owner, manager, warehouse supervisor, warehouse, sales agent, support, finance, viewer. Owners can create custom roles, but only with permissions they hold themselves.
- **Permissions are checked twice:** by the API route guards, and by **PostgreSQL row-level security** on every table (business, permission and warehouse).
- **Warehouse scope:** people see only their assigned locations (except owner and warehouse supervisor).
- **Audit trail:** every successful change (person, action, object, result, time), domain events, sync runs, and client errors.
- **Secrets:** provider credentials are encrypted at rest (`OPERIX_SECRETS_KEY`). Passwords use argon2id. Shopify and courier webhooks are signature-verified.
- **Rate limits:** on sign-in and per caller.

## 11. Tech stack

| Layer | Technology |
|---|---|
| Language | **TypeScript** everywhere (strict, `exactOptionalPropertyTypes`) |
| Web console | **React 18**, **Vite 6**, **Tailwind CSS 3**, **TanStack Query 5**, React Router 7 |
| API | **Fastify 5**, Zod contracts, OpenAPI generation, pino logging |
| Database | **PostgreSQL 15+** with row-level security; one portable schema (Supabase or any Postgres) |
| Cache and sessions | **Redis 7** (ioredis) |
| Real-time | Postgres LISTEN/NOTIFY → server-sent events |
| Auth | Local (argon2id) or Supabase Auth (`SATURN_AUTH`) |
| AI agents | MCP server (`apps/mcp`) |
| Automation | n8n workflows (`n8n-workflows/`), outbound webhooks, outbox events |
| Testing | **Vitest** (unit and integration), Testing Library, Playwright for browser checks |
| Tooling | pnpm workspaces, ESLint, Prettier, Husky git hooks, GitHub Actions CI |
| Brand UI | Emerald `#006B3F`, gold `#C5A34D`; Nunito Sans and Cairo fonts |

## 12. Architecture & repository layout

```
                ┌──────────────────────────────── SATURN ────────────────────────────────┐
 Shopify  ◀──▶  │  apps/web  (React console, EN/AR) ◀── live events (SSE) ──┐           │  ──▶ Bosta / couriers
 webhooks  ──▶  │        │ REST /v1                                         │           │  ──▶ WhatsApp · email
                │        ▼                                                  │           │  ──▶ n8n · webhooks
                │  apps/api  (Fastify)  ── sync engine · scheduler · event bus ┘           │
                │        │ RLS per business/role/warehouse        │ sessions             │
                │        ▼                                       ▼                      │
                │   PostgreSQL ◀── LISTEN/NOTIFY ──▶ other API servers      Redis         │
                │  apps/mcp  (tools for AI agents, same permissions)                     │
                └────────────────────────────────────────────────────────────────────────┘
```

```
EcommerceERP/
├─ saturn/                     # the product (pnpm monorepo)
│  ├─ apps/
│  │  ├─ api/                  # Fastify API, sync engine, workers, integrations
│  │  │  └─ src/
│  │  │     ├─ integrations/shopify/   # product, cost, stock, order, customer sync
│  │  │     ├─ integrations/bosta/     # shipments and delivery status
│  │  │     ├─ sync/                   # orchestrator, scheduler, routes
│  │  │     ├─ realtime/               # event bus (LISTEN/NOTIFY)
│  │  │     ├─ finance/ settlements/   # profit per order, COD reconciliation
│  │  │     └─ …                       # orders, inventory, warehouse, support, …
│  │  ├─ web/                  # React console (pages/, components/, lib/)
│  │  └─ mcp/                  # MCP server for AI agents
│  ├─ packages/                # contracts (Zod + OpenAPI), domain, db, events, integrations, shared
│  ├─ start.sh                 # one-command local run
│  └─ RUNNING.md               # manual run guide
├─ supabase/migrations/        # the database schema (portable PostgreSQL)
├─ n8n-workflows/              # automation workflows
├─ docs/                       # database guide and project docs
└─ ROADMAP.md                  # phases and task board
```

## 13. How to use it day to day

**Morning**
1. Open the **Dashboard** and work through **Needs attention today**.
2. Read the **Morning report** (also sent to WhatsApp or Telegram).

**Orders**
1. New Shopify orders arrive automatically, also live by webhook.
2. On **Orders**, check several orders and **Validate** against a warehouse. Out-of-stock orders go on hold.
3. Then **Confirm** (or use the Confirmations queue for COD calls), then **Allocate**.

**Warehouse**
1. On **Warehouse**, check the orders and **Create pick batch**.
2. Record picks.
3. Press **Pack**, scan items (camera, USB scanner or typing), add a packing photo, and **Seal**.
4. Do the courier handover.

**Shipping**
1. Attach the Bosta tracking number on the order (or let Bosta link it).
2. Statuses then update automatically.
3. SATURN **fulfils the order in Shopify with the tracking number**, and marks it delivered there when it's delivered.

**Money**
1. Import product costs once (**Costs** → CSV, or enter them in Shopify; they sync both ways).
2. Set the fee estimates.
3. Each week, import the courier statement on **COD reconciliation** and chase **unpaid** and **short** orders.
4. Check **Profit per order** for loss-making orders.

**Customer service**
1. Work through tickets by SLA.
2. **Assign to me**, reply using **saved replies**, and **open tickets from an order**.
3. Use the **customer timeline** for context.

**Anytime**
- Press the floating **sync** button to bring everything up to date.
- Use **Undo** on a toast to reverse a mistake.

## 14. Configuration

All settings live in `saturn/.env` (copied from `.env.example` by `start.sh`). `.env` files are git-ignored.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://saturn:saturn@localhost:5432/saturn` | Any PostgreSQL 15+ (Supabase: Session pooler + `DATABASE_SSL=require`) |
| `REDIS_URL` | `redis://localhost:6379` | Sessions and rate limits |
| `SATURN_AUTH` | `local` | `local` (passwords in SATURN) or `supabase` (Supabase Auth; then also `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`) |
| `OPERIX_SECRETS_KEY` | — | 32-byte base64 key that encrypts saved credentials: `openssl rand -base64 32` |
| `SYNC_INTERVAL_MINUTES` | `60` | Automatic full sync (`0` = off) |
| `SYNC_DEBOUNCE_SECONDS` | `20` | Quiet time after a change before syncing |
| `SYNC_MIN_GAP_SECONDS` | `60` | Minimum gap between change-triggered syncs |
| `BOSTA_SYNC_MINUTES` | `10` | Bosta-only status refresh |
| `BOSTA_*`, `SMTP_*`, … | — | Optional providers (see `.env.example`) |

**In-app settings:**
- Fee estimates: **Costs** page.
- Returns policy, lead routing and handover cutoff: **Settings**.
- Shopify and Bosta connections: **Integrations**.

## 15. Development

Run these from `saturn/`:

| Command | What it does |
|---|---|
| `./start.sh` | Runs everything and opens the console |
| `pnpm dev:api` / `pnpm dev:web` | Runs the API (`:3001`) or the console (`:5173`) on its own |
| `pnpm lint` | ESLint, zero warnings allowed |
| `pnpm typecheck` | TypeScript across every package |
| `pnpm test` | Vitest (≈ 660 tests run without a database) |
| `RUN_DB_TESTS=1 pnpm test` | Also the database tests (against a real Postgres) |
| `pnpm db:migrate:operix` | Applies `supabase/migrations/` (never edit an applied migration; add a new one) |
| `pnpm --filter @saturn/api bootstrap:owner` | Creates a business and its owner (`BOOTSTRAP_*` env vars) |

**Built-in safety tests** (they fail the build if broken):
- every write route is **audited**;
- every write is **safe to repeat**;
- every route is in the **OpenAPI** spec;
- English and Arabic translations are **complete and consistent**;
- data-flow invariants hold.

A pre-push hook runs lint, typecheck and tests.

## 16. API

- **REST, under `/v1`:** 287 endpoints, all described in the OpenAPI spec (`packages/contracts/src/openapi.ts`).
- **Errors:** RFC 7807 problem+json, with a `requestId` you can find in the server log.
- **Authentication:** `Authorization: Bearer <session token>` or an API key (`X-API-Key`), each limited by role or scopes.
- **Key additions:**
  - **Sync:** `POST /v1/sync/run`, `GET /v1/sync/status`, `GET /v1/sync/runs`
  - **Live events:** `GET /v1/events/stream`
  - **Today panel:** `GET /v1/dashboard/today`
  - **Profit:** `GET /v1/finance/profit/by-order`, `GET /v1/orders/:id/profit`
  - **Costs:** `POST /v1/finance/unit-costs/import`
  - **COD reconciliation:** `GET /v1/settlements/report`, `POST /v1/settlements/import`
  - **Customers:** `GET /v1/customers/summary`, `GET /v1/customers/:id/timeline`
  - **Warehouse:** `GET /v1/warehouse/queue`, `GET /v1/warehouse/orders/:id/progress`
  - **Saved replies:** `GET /v1/macros`
  - **Crash reports:** `POST /v1/client-errors`

## 17. Integrations & tools

| Integration / tool | Role |
|---|---|
| **Shopify** (Admin GraphQL 2025-01, webhooks) | Two-way: products, costs, stock, orders and history, order status (cancel, fulfil with tracking, delivered), customers |
| **Bosta** (plus Egypt Post and J&T statement formats) | Shipments, tracking, delivery status (webhook and polling), COD statements |
| **WhatsApp / Telegram / email** | Confirmations, automatic messages, morning report |
| **n8n** | Workflow automation (e.g. Shopify order flow) via webhooks |
| **MCP server** | AI agents (Claude and others) use SATURN with the caller's permissions, fully audited |
| **Outbound webhooks and outbox** | Domain events for external systems |
| **Supabase** (optional) | Hosted PostgreSQL and Auth on the same schema |
| **Cloudflare Tunnel** (dev) | A public URL for Shopify webhooks during local development |

## 18. Known limits & roadmap

- **Bosta live:** shipment creation and delivery tracking need a Bosta account connected. The fulfil-with-tracking and delivered push to Shopify was verified with a test shipment.
- **Store currency:** the test store is set to **USD**, so amounts show `$`. Set the store currency in Shopify (Settings → General) for EGP.
- **Shopify webhooks** need a public URL (tunnel or deployment). Hourly and change-triggered syncs still pull everything without one.
- **Camera scanning** uses the browser's barcode reader (Chrome on Android, Chrome and Edge on desktop). Elsewhere, use a USB scanner or typing.
- **Next steps:**
  - "Ask SATURN": natural-language questions over the business data, with Claude.
  - Suggested ticket replies.
  - Deployment with a fixed domain.
  - Automated end-to-end browser tests in CI.

## 19. Troubleshooting

| Problem | Fix |
|---|---|
| "Can't save credentials" | Set `OPERIX_SECRETS_KEY` in `saturn/.env` and restart |
| Orders don't import ("not approved to access …") | In the Shopify Dev Dashboard, request **Protected customer data** for name, email, phone and address |
| The sync shows "partial" | Open the sync panel; each step shows its own error. The other steps still ran. |
| A Shopify cancellation didn't apply | The order had already left the warehouse. See **Exceptions**. |
| Port 5432 or 1025 already in use | Stop old containers (`start.sh` stops the previous `ops-hub-*` ones automatically) |
| A page says "SATURN was updated" | Reload. A new version was deployed. |

## 20. Brand & license

- **SATURN**, the Commerce Operating System. In Arabic: **ساترن**.
- **Tagline:** *Your Business. In Perfect Orbit.*
- **Palette:**
  - Emerald `#006B3F`
  - Gold `#C5A34D`
  - Deep green `#003520`
  - Warm background `#FAFAF8`
- **Fonts:** Nunito Sans; Cairo for Arabic.
- **Logo:** `saturn/apps/web/src/layout/SaturnLogo.tsx`

[MIT](LICENSE). Third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). This repository began as a fork of [REA](https://github.com/morluto/rea); its original README is at [`docs/readme/README_rea.md`](docs/readme/README_rea.md).
