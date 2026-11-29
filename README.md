<div align="center">

<img src="saturn/apps/web/public/favicon.svg" width="96" alt="SATURN logo" />

# SATURN

**The Commerce Operating System — Your Business. In Perfect Orbit.**

**ساترن — نظام تشغيل التجارة**

[![SATURN CI](https://github.com/ahmedmohamedtahaa2001/EcommerceERP/actions/workflows/saturn-ci.yml/badge.svg)](https://github.com/ahmedmohamedtahaa2001/EcommerceERP/actions/workflows/saturn-ci.yml)

[What it is](#what-it-is) · [Quick start](#quick-start) · [Modules](#modules) · [Architecture](#architecture) · [Integrations](#integrations) · [Development](#development) · [Documentation](#documentation)

</div>

---

## What it is

SATURN is one platform for running an e-commerce business. It connects the store, the warehouse, shipping, customers, finance and automation, so the whole operation works as one system instead of a pile of disconnected tools.

It is built for the Egyptian market first:

- Cash on delivery (COD) and COD reconciliation
- Courier integrations
- Delivery-failure and returns tracking
- Real profit per order
- A bilingual console in **English** (the default) and **Arabic** (RTL)

## Quick start

**You need:** Node.js 20+, pnpm 10 (`corepack enable pnpm`), and Docker Desktop.

```sh
git clone https://github.com/ahmedmohamedtahaa2001/EcommerceERP.git
cd EcommerceERP/saturn
./start.sh
```

`start.sh` does everything in one go:

1. Starts Docker (Postgres, Redis, Mailpit).
2. Installs dependencies and creates `.env`.
3. Applies database migrations.
4. Creates a demo owner.
5. Starts the API and the console.
6. Opens **http://localhost:5173** in your browser.

Sign in with:

| Email | Password |
|---|---|
| `owner@saturn.local` | `saturn-demo-password` |

Press **Ctrl+C** to stop. For the step-by-step manual setup, see [`saturn/RUNNING.md`](saturn/RUNNING.md).

### Why Docker?

Docker only runs three supporting services. The API and the console run directly on your machine.

| Service | Port | Used for |
|---|---|---|
| PostgreSQL 16 | 5432 | All data |
| Redis 7 | 6379 | Sign-in sessions and rate limits |
| Mailpit | 1025 / [8025](http://localhost:8025) | Catches outgoing emails for local testing |

You can point `DATABASE_URL` and `REDIS_URL` in `saturn/.env` at hosted services instead, such as Supabase and Upstash.

## Modules

| Area | What you can do |
|---|---|
| **Operations** | Dashboard, orders, confirmations, alerts, quotations, approvals, fulfillment analytics, shipping queue, delivery, returns, exceptions, leads |
| **Inventory** | Availability (ATP per SKU and location), stock movements, adjustments, transfers, reservations, locations, purchasing and receiving |
| **Catalog** | Products and variants, bundles, CSV product import, bulk changes |
| **Customers** | Customer profiles, lifecycle and segments, customer service inbox |
| **Money** | Money and profit, costs, COD reconciliation |
| **Analytics** | Analytics, morning report, report library, scheduled reports, automatic messages |
| **Administration** | Team and roles (RBAC per location), audit log, API keys, settings, integrations, encrypted credentials, AI agents |

## Architecture

```
               ┌──────────────────────── SATURN ────────────────────────┐
 Shopify ──▶   │  apps/web (React console)  ◀──▶  apps/api (Fastify)    │  ──▶ Bosta / couriers
 webhooks      │                                   │   │                │  ──▶ WhatsApp / email
               │                       PostgreSQL ◀┘   └▶ Redis         │
               │                     (RLS per org)        (sessions)    │
               │  apps/mcp (tools for AI agents)                        │
               └────────────────────────────────────────────────────────┘
```

**Stack:** TypeScript everywhere.

- **Web:** React 18, Vite, Tailwind, TanStack Query.
- **API:** Fastify with Zod contracts.
- **Database:** PostgreSQL 15+ with row-level security. The same schema runs on Supabase or any Postgres.
- **Tooling:** Redis, Vitest, pnpm workspaces.

### Repository layout

```
EcommerceERP/
├─ saturn/                  # ← the product (pnpm monorepo)
│  ├─ apps/
│  │  ├─ api/               # Fastify HTTP API + background workers
│  │  ├─ web/               # React operations console (EN / AR)
│  │  └─ mcp/               # MCP server so AI agents can use SATURN
│  ├─ packages/
│  │  ├─ contracts/         # Zod schemas + OpenAPI
│  │  ├─ db/                # Legacy Drizzle schema & seed tools
│  │  ├─ domain/            # Pure business logic
│  │  ├─ events/            # Event types, outbox, dispatcher
│  │  ├─ integrations/      # Storefront / courier / payment / messaging adapters
│  │  └─ shared/            # Money, phone, dates, i18n, errors, logger
│  ├─ docs/                 # Architecture, decisions, API, plans
│  ├─ start.sh              # One-command local run
│  └─ RUNNING.md            # Manual run guide + test users
├─ supabase/migrations/     # The portable database schema (Supabase or any Postgres)
├─ n8n-workflows/           # n8n automations (e.g. Shopify order flow)
├─ docs/                    # Database guide and project docs
└─ ROADMAP.md               # Phases and task board
```

## Integrations

| Integration | What it does | How to connect |
|---|---|---|
| **Shopify** | Imports products, **stock and locations**, and existing orders (buttons on the Integrations page), and receives new orders by webhook (signed and verified). Customers, with their emails, are created from orders. | Console → **Integrations** → Shopify. Enter the store domain, the client ID and secret, and the webhook signing secret (the client secret). |
| **Bosta** | Creates shipments, follows the delivery status, and moves orders with it. | Console → **Integrations** → Bosta. Enter the API key. |
| **n8n** | Workflow automation through webhooks. | See `n8n-workflows/` |
| **AI agents** | Natural-language operations through MCP, with permissions and audit. | `saturn/apps/mcp` |

**Shopify setup notes:**

- The app needs **protected customer data** access (name, email, phone, address) in the Shopify Dev Dashboard. Without it, orders can't be read.
- Webhooks need a public URL. Locally, use a tunnel: `cloudflared tunnel --url http://localhost:5173`.

## Configuration

All settings live in `saturn/.env`. Copy them from `saturn/.env.example`; `start.sh` does this for you.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | `postgres://saturn:saturn@localhost:5432/saturn` | Any PostgreSQL 15+. On Supabase, use the Session pooler URL with `DATABASE_SSL=require`. |
| `REDIS_URL` | `redis://localhost:6379` | Sessions and rate limits |
| `SATURN_AUTH` | `local` | `local` checks passwords in the API. `supabase` uses Supabase Auth. |
| `OPERIX_SECRETS_KEY` | — | 32-byte base64 key that encrypts saved provider credentials. Generate it with `openssl rand -base64 32`. |
| `BOSTA_*`, `SMTP_*`, … | — | Optional provider settings. See `.env.example`. |

> `.env` files are git-ignored. Never commit real keys.

## Development

Run these from `saturn/`:

| Command | What it does |
|---|---|
| `./start.sh` | Runs everything locally and opens the console |
| `pnpm dev:api` / `pnpm dev:web` | Runs the API (`:3001`) or the console (`:5173`) on its own |
| `pnpm lint` | ESLint, with zero warnings allowed |
| `pnpm typecheck` | TypeScript checks for every package |
| `pnpm test` | Unit and integration tests (Vitest) |
| `RUN_DB_TESTS=1 pnpm test` | Also runs the database tests against a real Postgres |
| `pnpm db:migrate:operix` | Applies the schema in `supabase/migrations/` |
| `pnpm --filter @saturn/api bootstrap:owner` | Creates a business and its owner. Set the `BOOTSTRAP_*` env vars first. |

- **Before every commit:** `lint`, `typecheck` and `test` must pass. A git hook runs them before each push.
- **Database rule:** never edit a migration that has already been applied. Add a new one instead.

## Documentation

| Document | Contents |
|---|---|
| [`saturn/RUNNING.md`](saturn/RUNNING.md) | Running locally step by step, and test users |
| [`saturn/README.md`](saturn/README.md) | Developer reference for the monorepo (auth, tenancy, commands) |
| [`docs/operix-database.md`](docs/operix-database.md) | Database schema, roles and permissions, moving between Postgres hosts |
| [`saturn/docs/`](saturn/docs) | Architecture, decisions (ADRs), API, automation, plans |
| [`ROADMAP.md`](ROADMAP.md) | Phases, tasks and progress |
| [`FEATURES.md`](FEATURES.md) | Feature list |
| `saturn/docs/shopify-connection.md` | Your local Shopify setup guide in English and Egyptian Arabic. It contains real credentials, so it's git-ignored and only exists on your machine. |

## Brand

- **Name and category:** SATURN, the Commerce Operating System. In Arabic: **ساترن**.
- **Tagline:** *Your Business. In Perfect Orbit.*
- **Palette:**

  | Color | Hex |
  |---|---|
  | Emerald | `#006B3F` |
  | Gold | `#C5A34D` |
  | Deep green | `#003520` |
  | Warm background | `#FAFAF8` |

- **Font:** Nunito Sans, with Cairo for Arabic.
- **Logo:** `saturn/apps/web/src/layout/SaturnLogo.tsx`. The favicon is in `saturn/apps/web/public/`.

## License

[MIT](LICENSE). Third-party notices are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). This repository began as a fork of [REA](https://github.com/morluto/rea); its original README is kept at [`docs/readme/README_rea.md`](docs/readme/README_rea.md).
