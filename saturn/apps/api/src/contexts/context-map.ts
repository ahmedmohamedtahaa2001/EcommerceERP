/**
 * SATURN's bounded contexts (Domain-Driven Design): which modules each one
 * owns and which other contexts it may use. `tests/context-map.test.ts`
 * enforces this file against the code:
 *
 * - every folder under `contexts/<context>/` is listed here, and only there;
 * - an import from one context into another must be in `uses`
 *   (every context may use `platform`, the shared kernel, and `infrastructure`);
 * - `infrastructure/` uses no context except `platform` (it implements
 *   platform's ports, such as the Supabase auth provider);
 * - no context imports the composition root (`app.ts`, `wiring.ts`,
 *   `operations/`).
 *
 * To add a dependency between contexts, add it to `uses` here on purpose,
 * and prefer an event or a port over reaching into another context's store.
 * See `saturn/docs/architecture/ddd.md`.
 */

export interface BoundedContext {
  /** What the context is responsible for, in the business's words. */
  purpose: string;
  /** Module folders under `contexts/<name>/`. */
  modules: readonly string[];
  /** Other contexts it may import from, besides platform and infrastructure. */
  uses: readonly ContextName[];
}

export type ContextName =
  | "sales"
  | "catalog"
  | "inventory"
  | "fulfillment"
  | "finance"
  | "customers"
  | "support"
  | "analytics"
  | "automation"
  | "integration"
  | "manufacturing"
  | "platform";

export const CONTEXT_MAP: Readonly<Record<ContextName, BoundedContext>> = {
  sales: {
    purpose: "Taking orders: intake from every channel, checks, COD confirmation, quotes, holds, order lifecycle, routing to a warehouse, fraud risk, cart recovery.",
    modules: ["orders", "confirmations", "quotes", "channels", "cart-recovery", "risk", "routing"],
    uses: ["automation", "finance", "integration", "inventory", "support"],
  },
  catalog: {
    purpose: "What is sold: products, variants, SKUs, prices, availability, bulk price changes.",
    modules: ["catalog", "availability", "bulk"],
    uses: [],
  },
  inventory: {
    purpose: "Where stock is and how much: locations, balances, reservations, movements, transfers, counts, receiving, putaway, purchasing, suppliers, reorder.",
    modules: ["inventory", "stock", "warehouse", "receiving", "putaway", "purchase-orders", "suppliers", "reorder"],
    uses: ["analytics", "catalog"],
  },
  fulfillment: {
    purpose: "Getting orders to customers: pick and pack, shipments, carrier tracking, returns and exchanges, delivery performance.",
    modules: ["fulfillment", "shipments", "tracking", "returns", "delivery-analytics"],
    uses: ["finance", "integration", "inventory", "sales"],
  },
  finance: {
    purpose: "Money: profit per order and product, COD with the courier, payments, settlements, reconciliation, accounting.",
    modules: ["finance", "accounting", "cash", "cod", "payments", "settlements", "reconciliation", "supplier-accounts"],
    uses: ["sales"],
  },
  customers: {
    purpose: "Who buys: customer profiles, lifecycle, segments, consent, duplicates, leads.",
    modules: ["customers", "crm", "customer-insights", "segments", "leads"],
    uses: ["analytics", "fulfillment"],
  },
  support: {
    purpose: "Customer service: tickets and conversations, inbox, SLAs, work locks.",
    modules: ["support", "tickets", "inbox", "conversations", "work-locks"],
    uses: ["finance", "integration"],
  },
  analytics: {
    purpose: "Read models: dashboard, KPIs, reports and report library, scorecards, morning digest, exports.",
    modules: ["dashboard", "kpis", "reports", "report-library", "scorecards", "digest", "exports"],
    uses: ["customers", "finance", "integration"],
  },
  automation: {
    purpose: "Rules that act for people: flows (drawn by the owner, run per order), offers and tag rules, automations, recipes, agent playbooks, approvals, notifications.",
    modules: ["automations", "recipes", "flows", "playbooks", "approvals", "notifications"],
    uses: ["customers", "integration"],
  },
  integration: {
    purpose: "Anti-corruption layer to the outside: Shopify two-way sync, Bosta and other carriers, connectors, outbound webhooks, the sync engine.",
    modules: ["integrations", "connections", "whatsapp", "webhooks", "sync", "webhook-inbox", "health"],
    uses: ["finance", "fulfillment", "inventory", "sales"],
  },
  manufacturing: {
    purpose: "Making what is sold: work centers, operations, materials (inventory items kept away from Shopify), fabric rolls and issues to orders, cutting (markers, lays, bundles), floor (bundles through the steps, WIP), workforce (lines, workers and skills, shifts, downtime, handovers, targets), BOM and routing versions, production demand, manufacturing orders, operation jobs and runs.",
    modules: ["engineering", "planning", "production", "materials", "cutting", "floor", "workforce"],
    uses: [],
  },
  platform: {
    purpose: "Shared kernel: identity and sign-in, members and roles, API keys, audit trail, company and settings, super admin, reference data (geo), system health.",
    modules: [
      "auth",
      "users",
      "roles",
      "api-keys",
      "audit",
      "company",
      "settings",
      "platform",
      "platform-admin",
      "meta",
      "sandbox",
      "observability",
      "dlq",
      "client-errors",
      "geo",
    ],
    uses: ["integration", "inventory"],
  },
};

/** Technical building blocks with no business rules (database, events, jobs, network). */
export const INFRASTRUCTURE_MODULES = ["supabase", "events", "realtime", "jobs", "net"] as const;
