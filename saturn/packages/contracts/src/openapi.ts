import { z, type ZodType } from "zod";

/**
 * The single registry of every HTTP route SATURN exposes. The OpenAPI 3.1
 * document is generated from it, and a test asserts that every route the
 * Fastify app actually registers appears here (and therefore in the spec).
 */

export interface RouteDefinition {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  summary: string;
  tag: string;
  /** Zod schema for the JSON request body, when the route takes one. */
  body?: ZodType;
  /** Zod schema for the query string, when the route reads one. */
  query?: ZodType;
  /** Zod schema for the success response body. */
  response?: ZodType;
  /** Public route (no auth required). */
  public?: boolean;
  /** Required API-key scope, when the route is scope-guarded. */
  scope?: string;
  /**
   * Platform-administrator (super admin) session only. No API-key scope
   * applies: keys belong to one business and are always refused here.
   */
  platformAdmin?: true;
}

export const ROUTE_REGISTRY: RouteDefinition[] = [
  // Health & docs
  {
    method: "get",
    path: "/healthz",
    summary: "Liveness probe",
    tag: "Health",
    public: true,
  },
  {
    method: "get",
    path: "/readyz",
    summary: "Readiness probe",
    tag: "Health",
    public: true,
  },
  {
    method: "get",
    path: "/v1/openapi.json",
    summary: "OpenAPI 3.1 document",
    tag: "Health",
    public: true,
  },
  {
    method: "get",
    path: "/docs",
    summary: "API documentation page",
    tag: "Health",
    public: true,
  },

  // Auth
  {
    method: "post",
    path: "/v1/auth/login",
    summary: "Staff login",
    tag: "Auth",
    public: true,
  },
  {
    method: "post",
    path: "/v1/auth/logout",
    summary: "Log out",
    tag: "Auth",
    scope: "users:read",
  },
  {
    method: "get",
    path: "/v1/auth/me",
    summary: "Current session",
    tag: "Auth",
    scope: "users:read",
  },
  {
    method: "post",
    path: "/v1/auth/bootstrap",
    summary:
      "Supabase backend: create your organization and become its admin (needs a Supabase access token, no permission)",
    tag: "Auth",
    public: true,
  },

  // API keys
  {
    method: "post",
    path: "/v1/api-keys",
    summary: "Create an API key",
    tag: "API keys",
    scope: "api_keys:write",
  },
  {
    method: "get",
    path: "/v1/api-keys",
    summary: "List API keys",
    tag: "API keys",
    scope: "api_keys:read",
  },
  {
    method: "delete",
    path: "/v1/api-keys/:id",
    summary: "Revoke an API key",
    tag: "API keys",
    scope: "api_keys:write",
  },

  // Audit
  {
    method: "get",
    path: "/v1/audit",
    summary: "Read the audit log",
    tag: "Audit",
    scope: "audit:read",
  },

  // Geo
  {
    method: "get",
    path: "/v1/geo/governorates",
    summary: "List governorates",
    tag: "Geo",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/geo/districts",
    summary: "List districts",
    tag: "Geo",
    scope: "orders:read",
  },

  // Meta
  {
    method: "get",
    path: "/v1/meta/enums",
    summary: "Machine-readable enums",
    tag: "Meta",
    scope: "orders:read",
  },

  // Catalog
  {
    method: "post",
    path: "/v1/products",
    summary: "Create a product",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "get",
    path: "/v1/products",
    summary: "List products (?search= name, SKU or barcode; ?status=draft|active|archived)",
    tag: "Catalog",
    scope: "products:read",
  },
  {
    method: "get",
    path: "/v1/products/:id",
    summary: "Read a product",
    tag: "Catalog",
    scope: "products:read",
  },
  {
    method: "patch",
    path: "/v1/products/:id",
    summary: "Update a product",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "post",
    path: "/v1/products/import",
    summary: "Bulk import products",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "get",
    path: "/v1/products/:productId/variants",
    summary: "List variants of a product",
    tag: "Catalog",
    scope: "products:read",
  },
  {
    method: "post",
    path: "/v1/variants",
    summary: "Create a variant",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "get",
    path: "/v1/variants/:id",
    summary: "Read a variant",
    tag: "Catalog",
    scope: "products:read",
  },
  {
    method: "patch",
    path: "/v1/variants/:id",
    summary: "Update a variant (SKU, prices, compare-at price, barcode, attributes, images); pushed to Shopify",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "delete",
    path: "/v1/variants/:id",
    summary: "Delete a variant without orders or stock; removed from Shopify too",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "delete",
    path: "/v1/products/:id",
    summary:
      "Delete a product and its variants, here and in Shopify; refused (409) when orders or stock point at it",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "get",
    path: "/v1/products/sales-summary",
    summary: "Orders, units and revenue per product (all time, cancelled and returned orders excluded)",
    tag: "Catalog",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/products/:id/sales",
    summary: "One product's sales: totals, per variant, per day (?days=30) and its latest orders",
    tag: "Catalog",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/analytics/products",
    summary:
      "Best and slowest sellers over a period (?days= or ?from=&to=, ?limit=): top by units, revenue and orders, by category, per day",
    tag: "Analytics",
    scope: "reports:read",
  },

  // Locations & bins
  {
    method: "post",
    path: "/v1/locations",
    summary: "Create a location",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/locations",
    summary: "List locations",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/locations/:id",
    summary: "Read a location",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "delete",
    path: "/v1/locations/:id",
    summary: "Delete a location",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/locations/:locationId/bins",
    summary: "List bins in a location",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/bins",
    summary: "Create a bin",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/bins/:id",
    summary: "Read a bin",
    tag: "Inventory",
    scope: "inventory:read",
  },

  // Stock
  {
    method: "get",
    path: "/v1/customers",
    summary: "List customers, optionally searched by name, email or phone",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "post",
    path: "/v1/customers",
    summary: "Create a customer",
    tag: "Customers",
    scope: "customers:write",
  },
  {
    method: "get",
    path: "/v1/customers/:id",
    summary: "Read a customer with their saved addresses",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "patch",
    path: "/v1/customers/:id",
    summary: "Update a customer",
    tag: "Customers",
    scope: "customers:write",
  },
  {
    method: "post",
    path: "/v1/bins/:id/putaway",
    summary: "Place on-hand stock into a bin",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/bins/:id/contents",
    summary: "What a bin holds",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "patch",
    path: "/v1/locations/:id",
    summary: "Change a location's capacity (null removes the limit)",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/exports/orders.csv",
    summary: "Download orders as CSV",
    tag: "Exports",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/exports/products.csv",
    summary: "Download products and variants as CSV",
    tag: "Exports",
    scope: "products:read",
  },
  {
    method: "get",
    path: "/v1/exports/inventory.csv",
    summary: "Download stock balances as CSV",
    tag: "Exports",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/exports/customers.csv",
    summary: "Download customers as CSV",
    tag: "Exports",
    scope: "customers:read",
  },
  {
    method: "post",
    path: "/v1/bulk/products/status",
    summary: "Set the status of many products at once; reports each item",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "post",
    path: "/v1/bulk/products/prices",
    summary:
      "Change the prices of the priced variants of many products; reports each item",
    tag: "Catalog",
    scope: "products:write",
  },
  // Platform administration: super-admin sessions only, never API keys.
  {
    method: "get",
    path: "/v1/platform/stores",
    summary: "List every business with its linked Shopify store (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "post",
    path: "/v1/platform/stores",
    summary:
      "Create a business with its owner account and Shopify store link, verified with Shopify (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "get",
    path: "/v1/platform/stores/:id",
    summary: "A business, its store link (no secrets) and its accounts (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "patch",
    path: "/v1/platform/stores/:id",
    summary: "Rename a business (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "delete",
    path: "/v1/platform/stores/:id",
    summary:
      "Delete a business and all its data; body { confirmName } must equal its name. Kept in the platform audit log (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "get",
    path: "/v1/platform/stores/:id/shopify/instant-updates",
    summary: "Whether the store sends its changes (products, stock, orders, customers) to SATURN as they happen (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "put",
    path: "/v1/platform/stores/:id/shopify/instant-updates",
    summary: "Turn optional instant updates on or off: SATURN subscribes the store's change webhooks through its app (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "put",
    path: "/v1/platform/stores/:id/shopify",
    summary:
      "Change a business's Shopify store link; blank secrets keep the saved ones (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "delete",
    path: "/v1/platform/stores/:id/shopify",
    summary:
      "Disconnect a business from its Shopify store: orders stop arriving and sync stops; the business's data is kept (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "post",
    path: "/v1/platform/stores/:id/members",
    summary: "Add an account to a business (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "patch",
    path: "/v1/platform/stores/:id/members/:memberId",
    summary:
      "Change an account's name, email or role, or activate/deactivate it (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "delete",
    path: "/v1/platform/stores/:id/members/:memberId",
    summary:
      "Remove an account from a business; the account is deleted when it has no other business (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "put",
    path: "/v1/platform/stores/:id/members/:memberId/password",
    summary: "Set a new password for an account (platform administrator)",
    tag: "Platform",
    platformAdmin: true,
  },
  {
    method: "get",
    path: "/v1/users",
    summary: "List the business's team members and the roles the caller may assign",
    tag: "Users",
    scope: "users:read",
  },
  {
    method: "post",
    path: "/v1/users",
    summary: "Add a team member with an initial password",
    tag: "Users",
    scope: "users:write",
  },
  {
    method: "patch",
    path: "/v1/users/:id",
    summary: "Change a member's name, email or role, or activate and deactivate them",
    tag: "Users",
    scope: "users:write",
  },
  {
    method: "delete",
    path: "/v1/users/:id",
    summary:
      "Remove a member from the business (owners and managers; only roles you fully cover, never yourself)",
    tag: "Users",
    scope: "users:write",
  },
  {
    method: "put",
    path: "/v1/users/:id/locations",
    summary: "Set the locations a member may work at (owners and warehouse supervisors see all)",
    tag: "Users",
    scope: "users:write",
  },
  {
    method: "get",
    path: "/v1/integrations/bosta",
    summary:
      "Read the Bosta link: whether a key is saved, sync status, and the webhook path and secret",
    tag: "Settings",
    scope: "settings:read",
  },
  {
    method: "put",
    path: "/v1/integrations/bosta",
    summary:
      "Link or update the Bosta account (the key is checked with Bosta first)",
    tag: "Settings",
    scope: "settings:write",
  },
  {
    method: "delete",
    path: "/v1/integrations/bosta",
    summary: "Unlink the Bosta account",
    tag: "Settings",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/integrations/bosta/sync",
    summary:
      "Fetch recent Bosta deliveries now, link them to orders and apply status changes",
    tag: "Shipments",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/orders/:id/bosta-tracking",
    summary: "Attach a Bosta tracking number to an order and fetch its status",
    tag: "Shipments",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/integrations/shopify",
    summary:
      "Read the linked Shopify store (the secret is never returned) and the webhook path",
    tag: "Settings",
    scope: "settings:read",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/test-connection",
    summary:
      "Re-check the saved Shopify Admin API connection and record the result",
    tag: "Settings",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/integrations/shopify/imports",
    summary: "Shopify orders received and whether each was imported",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/imports/:id/retry",
    summary: "Try a failed Shopify order again",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/orders/backfill",
    summary: "Import the store's existing orders into the ERP (safe to rerun)",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/stock/sync",
    summary: "Mirror Shopify locations and available stock into SATURN (safe to rerun)",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/product-sync",
    summary: "Run a full two-way product sync with the connected Shopify store",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "post",
    path: "/v1/integrations/shopify/products/:id/push",
    summary: "Push one ERP product to Shopify now",
    tag: "Catalog",
    scope: "products:write",
  },
  {
    method: "get",
    path: "/v1/integrations/shopify/product-syncs",
    summary: "List recent Shopify product sync runs",
    tag: "Catalog",
    scope: "products:read",
  },
  {
    method: "get",
    path: "/v1/integrations/bosta/deliveries",
    summary: "List Bosta deliveries linked to ERP orders, one page at a time",
    tag: "Shipments",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/settings/company",
    summary: "Read the business profile: name, timezone, currency, country",
    tag: "Settings",
    scope: "settings:read",
  },
  {
    method: "patch",
    path: "/v1/settings/company",
    summary: "Change the business profile",
    tag: "Settings",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/orders/:id/transition",
    summary:
      "Move an order to its next status (confirm, cancel, ship, deliver); cancelling releases reserved stock",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/inventory/balances",
    summary: "Stock balances",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/inventory/movements",
    summary: "Stock movement ledger",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/inventory/movements",
    summary: "Record a stock movement",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/inventory/transfers",
    summary: "Move on-hand stock between two locations",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/inventory/availability",
    summary: "Available to promise",
    tag: "Inventory",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/inventory/adjustments",
    summary: "Adjust stock",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/inventory/reservations",
    summary: "Reserve stock",
    tag: "Inventory",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/inventory/reservations/:id/release",
    summary: "Release a reservation",
    tag: "Inventory",
    scope: "inventory:write",
  },

  // Orders
  {
    method: "post",
    path: "/v1/orders",
    summary: "Create an order",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/orders",
    summary: "List orders",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/orders/summary",
    summary: "Order counts and totals per status for a date window",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/orders/:id",
    summary: "Read an order",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/orders/:id/validate",
    summary: "Validate an order",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "put",
    path: "/v1/orders/:id/address",
    summary: "Change an order's delivery address (until it ships); a Shopify order is changed in Shopify too",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "put",
    path: "/v1/orders/:id/lines",
    summary: "Replace an order's items (while pending or on hold); a Shopify order is edited in Shopify too",
    tag: "Orders",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/orders/:id/events",
    summary: "Order event timeline",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/orders/:id/events",
    summary: "Add an order note",
    tag: "Orders",
    scope: "orders:write",
  },

  // Exceptions
  {
    method: "get",
    path: "/v1/exceptions",
    summary: "List exceptions",
    tag: "Exceptions",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/exceptions/:id",
    summary: "Read an exception",
    tag: "Exceptions",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/exceptions/:id/assign",
    summary: "Assign an exception",
    tag: "Exceptions",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/exceptions/:id/resolve",
    summary: "Resolve an exception",
    tag: "Exceptions",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/order-exceptions/:id/duplicate-review",
    summary: "Review a suspected duplicate order",
    tag: "Exceptions",
    scope: "orders:write",
  },

  // Shipments
  {
    method: "post",
    path: "/v1/shipments",
    summary: "Create a shipment",
    tag: "Shipments",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/shipments",
    summary: "List shipments",
    tag: "Shipments",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/shipments/:id",
    summary: "Read a shipment",
    tag: "Shipments",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/shipments/tracking/:trackingNumber",
    summary: "Shipment status by tracking number",
    tag: "Shipments",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/shipments/:id/status",
    summary: "Shipment status and events",
    tag: "Shipments",
    scope: "orders:read",
  },

  // Public tracking
  {
    method: "get",
    path: "/v1/track",
    summary: "Public order tracking",
    tag: "Tracking",
    public: true,
  },

  // Reports
  {
    method: "get",
    path: "/v1/reports/daily",
    summary: "Daily operations report",
    tag: "Reports",
    scope: "reports:read",
  },

  // Receiving, putaway and cycle counts
  {
    method: "post",
    path: "/v1/receipts",
    summary: "Receive stock into quarantine",
    tag: "Receiving",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/receipts",
    summary: "List receipts",
    tag: "Receiving",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/receipts/pending-lines",
    summary: "Received units still in quarantine, waiting to be released to a shelf",
    tag: "Receiving",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/receipts/:id/lines/:lineId/release",
    summary: "Release quarantined units into a bin",
    tag: "Receiving",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/putaway/suggestion",
    summary: "Suggest a putaway bin",
    tag: "Receiving",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/cycle-counts",
    summary: "List cycle counts",
    tag: "Receiving",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/cycle-counts/:id/count",
    summary: "Submit a cycle count",
    tag: "Receiving",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/cycle-counts/:id/approve",
    summary: "Approve a cycle count and post the variance",
    tag: "Receiving",
    scope: "inventory:write",
  },

  // COD confirmation and risk
  {
    method: "post",
    path: "/v1/cod-tasks",
    summary: "Create a COD confirmation task",
    tag: "COD",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/cod-tasks",
    summary: "List COD confirmation tasks",
    tag: "COD",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/cod-tasks/:id/attempt",
    summary: "Record a confirmation attempt",
    tag: "COD",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/orders/:id/risk-score",
    summary: "Risk score for an order",
    tag: "COD",
    scope: "orders:read",
  },

  // Returns and refunds
  {
    method: "post",
    path: "/v1/returns",
    summary: "Request a return",
    tag: "Returns",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/returns/:id",
    summary: "Read a return",
    tag: "Returns",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/returns/:id/transition",
    summary: "Move a return along its lifecycle",
    tag: "Returns",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/returns/:id/disposition",
    summary: "Disposition a received return",
    tag: "Returns",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/refunds",
    summary: "Request a refund",
    tag: "Returns",
    scope: "refunds:approve",
  },
  {
    method: "post",
    path: "/v1/refunds/:id/approve",
    summary: "Approve a refund (four-eyes rule)",
    tag: "Returns",
    scope: "refunds:approve",
  },

  // Settlement and reconciliation
  {
    method: "post",
    path: "/v1/settlements/import",
    summary: "Import a courier settlement file",
    tag: "Settlement",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/reconciliation/daily",
    summary: "Daily COD reconciliation",
    tag: "Settlement",
    scope: "reports:read",
  },

  // Dead-letter queue
  {
    method: "get",
    path: "/v1/dlq",
    summary: "List dead-lettered messages",
    tag: "DLQ",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/dlq/:id/replay",
    summary: "Replay one dead-lettered message",
    tag: "DLQ",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/dlq/replay-batch",
    summary: "Replay a batch of dead-lettered messages",
    tag: "DLQ",
    scope: "settings:write",
  },

  // Routing
  {
    method: "get",
    path: "/v1/routing/preview",
    summary: "Explain the routing choice for an order",
    tag: "Routing",
    scope: "orders:read",
  },

  // Webhooks
  {
    method: "post",
    path: "/v1/webhooks/carriers/:carrier/:tenantId",
    summary:
      "Carrier status webhook for one business, signed with the carrier's secret",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "post",
    path: "/v1/webhooks/bosta/:tenantId",
    summary:
      "Bosta status-change webhook for one business, authorized with the business's webhook secret",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "post",
    path: "/v1/webhooks/shopify/:tenantId/orders",
    summary:
      "Shopify orders/create webhook for one business, signed with the store's webhook secret",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "post",
    path: "/v1/webhooks/shopify/:tenantId/changes",
    summary:
      "Optional Shopify store-change webhook (products/*, inventory_levels/*, orders/*, customers/*…): signed by the store, starts a sync within seconds; the scheduled sync stays the main path",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "post",
    path: "/v1/webhook-subscriptions",
    summary: "Create an outbound webhook subscription",
    tag: "Webhooks",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/webhook-subscriptions",
    summary: "List outbound webhook subscriptions",
    tag: "Webhooks",
    scope: "settings:write",
  },
  {
    method: "delete",
    path: "/v1/webhook-subscriptions/:id",
    summary: "Delete an outbound webhook subscription",
    tag: "Webhooks",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/webhook-deliveries",
    summary: "List outbound webhook deliveries",
    tag: "Webhooks",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/webhook-deliveries/:id/replay",
    summary: "Replay a failed outbound webhook delivery",
    tag: "Webhooks",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/suppliers",
    summary: "Create a supplier",
    tag: "Sourcing",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/suppliers",
    summary: "List suppliers",
    tag: "Sourcing",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/suppliers/:id/products",
    summary: "Link products to a supplier by SKU (feeds reorder suggestions)",
    tag: "Purchasing",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/reorder/suggestions",
    summary: "Suggested purchase orders from the reorder engine",
    tag: "Sourcing",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/purchase-orders",
    summary: "Create a purchase order",
    tag: "Sourcing",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/purchase-orders",
    summary: "List purchase orders",
    tag: "Sourcing",
    scope: "inventory:read",
  },
  {
    method: "get",
    path: "/v1/purchase-orders/:id",
    summary: "Read a purchase order",
    tag: "Sourcing",
    scope: "inventory:read",
  },
  {
    method: "post",
    path: "/v1/purchase-orders/:id/transition",
    summary: "Move a purchase order along its lifecycle",
    tag: "Sourcing",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/purchase-orders/:id/lines/:lineId/receive",
    summary: "Receive units against a purchase order line",
    tag: "Sourcing",
    scope: "inventory:write",
  },
  {
    method: "get",
    path: "/v1/suppliers/:id/scorecard",
    summary: "Supplier scorecard",
    tag: "Scorecards",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/purchase-orders/:id/landed-cost",
    summary: "Allocate landed cost to purchase order lines",
    tag: "Scorecards",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/carriers/:carrier/scorecard",
    summary: "Carrier scorecard",
    tag: "Scorecards",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/claims",
    summary: "Open a carrier claim",
    tag: "Scorecards",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/claims/:id/close",
    summary: "Close a carrier claim",
    tag: "Scorecards",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/tickets",
    summary: "Create a support ticket",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/tickets",
    summary: "List support tickets",
    tag: "Inbox",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/tickets/:id/assign",
    summary: "Assign a ticket",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/tickets/:id/reply",
    summary: "Reply to a ticket",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/tickets/sweep-overdue",
    summary: "Escalate tickets past their SLA",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/inbox/messages",
    summary: "Ingest an inbound channel message",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/macros",
    summary: "List saved replies (macros) for the reply box",
    tag: "Inbox",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/client-errors",
    summary: "Report a console crash or a user-reported problem under its reference code",
    tag: "Audit",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/macros",
    summary: "Create a reply macro",
    tag: "Inbox",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/macros/:key/render",
    summary: "Render a reply macro",
    tag: "Inbox",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/customers/:id/profile",
    summary: "Unified customer profile",
    tag: "CRM",
    scope: "customers:read",
  },
  {
    method: "post",
    path: "/v1/consents",
    summary: "Record a consent decision",
    tag: "CRM",
    scope: "customers:write",
  },
  {
    method: "post",
    path: "/v1/segments",
    summary: "Create a segment",
    tag: "CRM",
    scope: "customers:write",
  },
  {
    method: "post",
    path: "/v1/segments/:key/refresh",
    summary: "Recompute a segment",
    tag: "CRM",
    scope: "customers:write",
  },
  {
    method: "get",
    path: "/v1/segments/:key/members",
    summary: "List segment members",
    tag: "CRM",
    scope: "customers:read",
  },
  {
    method: "post",
    path: "/v1/automations",
    summary: "Create an automation",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/automations/run",
    summary: "Run the automations subscribed to an event",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/kpis",
    summary: "KPI values for a day",
    tag: "KPIs",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/alerts/evaluate",
    summary: "Evaluate threshold alerts",
    tag: "KPIs",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/cart-recovery/run",
    summary:
      "Pull Shopify abandoned checkouts and send due WhatsApp reminders (firstDelayMinutes, followUpHours, maxSends, maxAgeHours, lookbackHours, dryRun)",
    tag: "Cart recovery",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/cart-recovery",
    summary: "List abandoned carts (?status=pending|sent|recovered|skipped|expired)",
    tag: "Cart recovery",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/cart-recovery/stats",
    summary: "Cart recovery funnel and recovered value (?days=30)",
    tag: "Cart recovery",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/alerts",
    summary: "List team alerts (open by default; ?view=all for every alert)",
    tag: "KPIs",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/alerts",
    summary:
      "Raise a team alert (kind, severity, message, optional dedupeKey and source); a repeat dedupeKey within 24h is a no-op",
    tag: "KPIs",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/alerts/:id/acknowledge",
    summary: "Acknowledge a team alert",
    tag: "KPIs",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/playbooks/morning-report",
    summary: "Morning operations report",
    tag: "Playbooks",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/playbooks/exception-triage",
    summary: "Group open exceptions and suggest next actions",
    tag: "Playbooks",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/playbooks/settlement-analysis",
    summary: "Analyse a settlement file",
    tag: "Playbooks",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/sandbox/reset",
    summary: "Reset the sandbox tenant to its fixture state",
    tag: "Playbooks",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/safety/check",
    summary: "Preview the agent safety decision for an action",
    tag: "Playbooks",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/connectors",
    summary: "List connectors and their health",
    tag: "Connectors",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/connectors/:name/success",
    summary: "Record a successful connector sync",
    tag: "Connectors",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/connectors/:name/failure",
    summary: "Record a failed connector sync",
    tag: "Connectors",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/notifications/templates",
    summary: "List notification templates",
    tag: "Notifications",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/notifications",
    summary: "Send a proactive notification",
    tag: "Notifications",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/orders/:id/risk-gate",
    summary: "Gate an order on its risk tier",
    tag: "COD",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/exchanges",
    summary: "Exchange an order line for a replacement",
    tag: "Returns",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/reconciliation/orders",
    summary: "Reconcile orders against a connector source",
    tag: "Settlement",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/reconciliation/orders/restore",
    summary: "Restore an order deleted locally from the source",
    tag: "Settlement",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/cycle-counts/generate",
    summary: "Generate the cycle counts due for a location",
    tag: "Receiving",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/starter-automations/install",
    summary: "Install the starter automations",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/starter-automations",
    summary: "List the starter automations",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/starter-automations/:key/enabled",
    summary: "Switch a starter automation on or off",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/starter-automations/:key/run",
    summary: "Run a starter automation against a payload",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/returns",
    summary: "List returns",
    tag: "Returns",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/returns/summary",
    summary: "Returns by reason and SKU",
    tag: "Returns",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/refunds",
    summary: "List refunds for approval",
    tag: "Returns",
    scope: "refunds:approve",
  },
  {
    method: "get",
    path: "/v1/connections/providers",
    summary: "Providers that can be connected, with their fields",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/connections",
    summary: "Connected provider accounts (secrets masked)",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/connections",
    summary: "Connect a provider account; secrets are stored encrypted",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "patch",
    path: "/v1/connections/:id",
    summary: "Update a connection's settings or secrets",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "delete",
    path: "/v1/connections/:id",
    summary: "Remove a connection",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/connections/:id/test",
    summary: "Check a connection's credentials with the provider",
    tag: "Connections",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/webhooks/connections/:id",
    summary: "Provider webhook verification handshake (WhatsApp)",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "post",
    path: "/v1/webhooks/connections/:id",
    summary: "Provider webhook (WhatsApp replies; signature-verified)",
    tag: "Webhooks",
    public: true,
  },
  {
    method: "get",
    path: "/v1/channel-imports",
    summary: "Orders received from store channels (Salla, EasyOrders), with failures and reasons",
    tag: "Channels",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/channel-imports/:id/retry",
    summary: "Retry a failed channel order import",
    tag: "Channels",
    scope: "orders:write",
  },
  {
    method: "patch",
    path: "/v1/leads/:id",
    summary: "Record what came from the conversation: source, request, quantity, next step and date",
    tag: "Leads",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/digest/settings",
    summary: "Morning report settings",
    tag: "Reports",
    scope: "settings:write",
  },
  {
    method: "put",
    path: "/v1/digest/settings",
    summary: "Change the morning report: hour, language, Telegram, emails, WhatsApp numbers",
    tag: "Reports",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/digest/preview",
    summary: "The morning report as it would be sent now",
    tag: "Reports",
    scope: "settings:write",
  },
  {
    method: "post",
    path: "/v1/digest/send-now",
    summary: "Send the morning report now",
    tag: "Reports",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/recipes",
    summary: "Automation recipes and their messages",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "put",
    path: "/v1/recipes",
    summary: "Turn recipes on or off and edit their messages",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/recipes/runs",
    summary: "Run inspector: what each recipe did",
    tag: "Automations",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/recipes/run-now",
    summary: "Run the enabled recipes now",
    tag: "Automations",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/support/tickets",
    summary: "Tickets for the desk (status=active|open|…, priority, mine=1), SLA order",
    tag: "Support",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/support/tickets/:id",
    summary: "A ticket with its conversation, customer and order",
    tag: "Support",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/support/tickets/:id/status",
    summary: "Change a ticket's status (reopening is tracked)",
    tag: "Support",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/support/tickets/:id/priority",
    summary: "Change a ticket's priority (recomputes its SLA)",
    tag: "Support",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/support/metrics",
    summary: "CS metrics: first response and resolution P50/P90, first-contact resolution, backlog, SLA, per agent",
    tag: "Support",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/work-locks",
    summary: "Who is working on which ticket, problem or COD task right now",
    tag: "Support",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/work-locks/heartbeat",
    summary: "Keep the caller's work locks alive; answers the items still held",
    tag: "Support",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/work-locks/:type/:id",
    summary: "Start working on an item (409 with the holder if someone else is on it; managers may force a take-over)",
    tag: "Support",
    scope: "orders:write",
  },
  {
    method: "delete",
    path: "/v1/work-locks/:type/:id",
    summary: "Stop working on an item",
    tag: "Support",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/customer-lifecycle",
    summary: "Customers per lifecycle stage and ready-made list, with the rules",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "put",
    path: "/v1/customer-lifecycle/rules",
    summary: "Change the lifecycle thresholds (VIP, at risk, lost, reorder window)",
    tag: "Customers",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/customer-lists/:key",
    summary: "Customers in a stage or list (reorder_candidates, high_value_inactive, contact_today); format=csv",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "get",
    path: "/v1/customers-duplicates",
    summary: "Probable duplicate customers (same email, or same name and street)",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "post",
    path: "/v1/customers-merge",
    summary: "Merge a duplicate into another customer: everything moves, the duplicate is deleted",
    tag: "Customers",
    scope: "customers:merge",
  },
  {
    method: "get",
    path: "/v1/orders/board",
    summary: "Orders board: lanes (new, item problem, address problem, preparing, shipping, completed) with totals",
    tag: "Orders",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/live",
    summary: "Open orders with stage, step age, total age, risk and SLA verdict",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/bottlenecks",
    summary: "Stuck work by stage: count, oldest, average delay, next action",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/breaches",
    summary: "Orders over their SLA now, with the reason (format=csv for a file)",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/timings",
    summary: "Stage timings avg/P50/P90 and reopened orders for a period",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/transitions",
    summary: "Order status changes with who, role and dwell time (format=csv for a file)",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/team",
    summary: "Picker and packer productivity from scan data, with the score formula",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/fulfillment/sla",
    summary: "Fulfillment SLA hours per stage and per channel",
    tag: "Fulfillment",
    scope: "orders:read",
  },
  {
    method: "put",
    path: "/v1/fulfillment/sla",
    summary: "Change the fulfillment SLA",
    tag: "Fulfillment",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/quotes",
    summary: "Quotations (filter by status)",
    tag: "Sales",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/quotes/:id",
    summary: "A quotation with its lines",
    tag: "Sales",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/quotes",
    summary: "Create a quotation from catalogue SKUs",
    tag: "Sales",
    scope: "orders:write",
  },
  {
    method: "patch",
    path: "/v1/quotes/:id",
    summary: "Change a draft quotation",
    tag: "Sales",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/quotes/:id/send",
    summary: "Send a quotation (over the discount limit it goes to approval first)",
    tag: "Sales",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/quotes/:id/accept",
    summary: "The customer accepted: turn the quotation into an order",
    tag: "Sales",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/quotes/:id/lost",
    summary: "Mark a quotation lost, with a reason",
    tag: "Sales",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/quotes/:id/export",
    summary: "The quotation as an Excel offer (lang=ar|en)",
    tag: "Sales",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/approvals",
    summary: "Approval requests (pending first)",
    tag: "Sales",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/approvals/:id/decide",
    summary: "Approve or reject a request (owner, manager, finance; not your own)",
    tag: "Sales",
    scope: "approvals:decide",
  },
  {
    method: "get",
    path: "/v1/report-library",
    summary: "Question-led reports the caller may run",
    tag: "Reports",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/report-library/:id",
    summary: "Run a library report for a period (money reports need finance access)",
    tag: "Reports",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/report-library/:id/export",
    summary: "Download a library report as Excel (xlsx) or CSV",
    tag: "Reports",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/shipping/to-ship",
    summary: "Orders ready to ship, oldest first, with their Bosta tracking number",
    tag: "Shipping",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/shipping/unmatched-orders",
    summary: "Orders marked as with the courier but without a tracking number",
    tag: "Shipping",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/shipping/bosta/bulk-create",
    summary: "Create Bosta deliveries for many orders at once",
    tag: "Shipping",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/shipping/bosta/labels",
    summary: "One PDF with the airway bills of up to 50 Bosta deliveries",
    tag: "Shipping",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/confirmations",
    summary: "COD orders waiting for the customer's confirmation (view=open|resolved)",
    tag: "Confirmations",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/confirmations/:taskId/send",
    summary: "Send or resend the confirmation request to the customer",
    tag: "Confirmations",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/confirmations/bulk-send",
    summary: "Send the confirmation request to many customers",
    tag: "Confirmations",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/confirmations/:taskId/resolve",
    summary: "Record the answer (confirmed, cancelled, changed, no answer); moves the order",
    tag: "Confirmations",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/confirmations/:taskId/reply",
    summary: "The customer's reply text, parsed (Arabic and English); moves the order",
    tag: "Confirmations",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/reports/confirmations",
    summary: "Who confirms, how fast, and whether confirmed orders get delivered",
    tag: "Reports",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/dashboard/attention",
    summary: "Orders to confirm, to ship and on hold, and open problems, longest-waiting first",
    tag: "Dashboard",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/dashboard/setup",
    summary: "Setup checklist computed from the business's data",
    tag: "Dashboard",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/finance/money-chain",
    summary: "Orders to cash to real profit, each line with its source",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/finance/cash-position",
    summary: "COD cash the courier holds now (delivered not settled, out for delivery)",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/finance/profit/by-product",
    summary: "Gross profit per product on delivered orders",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/finance/by-governorate",
    summary: "Orders, refusals at the door (RTO) and profit per governorate",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/finance/business-costs",
    summary: "Monthly business costs",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "put",
    path: "/v1/finance/business-costs",
    summary: "Set a month's amount for a cost category",
    tag: "Finance",
    scope: "finance:write",
  },
  {
    method: "delete",
    path: "/v1/finance/business-costs/:id",
    summary: "Remove a business cost",
    tag: "Finance",
    scope: "finance:write",
  },
  {
    method: "get",
    path: "/v1/finance/unit-costs",
    summary: "Current unit cost of every variant",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/variants/:id/costs",
    summary: "Unit cost history of a variant",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "put",
    path: "/v1/variants/:id/cost",
    summary: "Set a variant's unit cost from now on (older orders keep theirs)",
    tag: "Finance",
    scope: "finance:write",
  },
  {
    method: "get",
    path: "/v1/analytics/delivery",
    summary: "Delivery cycle and COD KPIs",
    tag: "Analytics",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/leads",
    summary: "Create a sales lead",
    tag: "Leads",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/leads",
    summary: "List sales leads",
    tag: "Leads",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/leads/workload",
    summary: "Open leads per assignee",
    tag: "Leads",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/leads/scorecards",
    summary: "Per-agent lead scorecards",
    tag: "Leads",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/leads/:id",
    summary: "Read a sales lead",
    tag: "Leads",
    scope: "orders:read",
  },
  {
    method: "post",
    path: "/v1/leads/:id/assign",
    summary: "Reassign a lead",
    tag: "Leads",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/leads/:id/stage",
    summary: "Move a lead to a new stage",
    tag: "Leads",
    scope: "orders:write",
  },
  {
    method: "post",
    path: "/v1/warehouse/batches",
    summary: "Create a pick batch from validated orders",
    tag: "Warehouse",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/warehouse/batches/:id/lines/:lineId/pick",
    summary: "Record a picked quantity",
    tag: "Warehouse",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/warehouse/orders/:id/pack",
    summary: "Pack an order by scanning its items",
    tag: "Warehouse",
    scope: "inventory:write",
  },
  {
    method: "post",
    path: "/v1/warehouse/handover",
    summary: "Scan parcels at courier handover",
    tag: "Warehouse",
    scope: "shipments:write",
  },
  {
    method: "get",
    path: "/v1/warehouse/metrics",
    summary: "Per-worker warehouse metrics",
    tag: "Warehouse",
    scope: "reports:read",
  },
  {
    method: "post",
    path: "/v1/sync/run",
    summary: "Sync the whole system now: products, stock, orders and deliveries (joins a running sync)",
    tag: "Sync",
    scope: "orders:write",
  },
  {
    method: "get",
    path: "/v1/sync/status",
    summary: "Running sync, last sync, connected integrations and the next scheduled sync",
    tag: "Sync",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/sync/runs",
    summary: "Recent sync runs with per-step results, trigger and who started them",
    tag: "Sync",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/events/stream",
    summary: "Live server-sent events for the console (data changed, sync progress)",
    tag: "Sync",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/dashboard/today",
    summary: "What needs someone today: late orders, low stock, failed deliveries, unanswered tickets, unpaid COD, sync problems",
    tag: "Dashboard",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/settlements/report",
    summary: "COD reconciliation: expected vs paid per delivered COD order, courier fees, unpaid and unmatched",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/finance/profit/by-order",
    summary: "Real profit per order: revenue − refunds − product cost − courier fees − COD fee",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "get",
    path: "/v1/orders/:id/profit",
    summary: "Real profit of one order, with how each part was obtained",
    tag: "Finance",
    scope: "finance:read",
  },
  {
    method: "post",
    path: "/v1/finance/unit-costs/import",
    summary: "Import product costs from CSV (sku,cost; costs in pounds)",
    tag: "Finance",
    scope: "finance:write",
  },
  {
    method: "get",
    path: "/v1/customers/:id/timeline",
    summary: "A customer's whole history: orders and their statuses, tickets, returns, refunds",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "get",
    path: "/v1/customers/summary",
    summary: "Customer headline numbers: total, ordered, repeat buyers, new this month",
    tag: "Customers",
    scope: "customers:read",
  },
  {
    method: "get",
    path: "/v1/warehouse/queue",
    summary: "Orders on the warehouse floor with their batch, pick and pack progress",
    tag: "Warehouse",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/warehouse/orders/:id/progress",
    summary: "One order's warehouse progress (batched, picked, packed, handed over)",
    tag: "Warehouse",
    scope: "orders:read",
  },
  {
    method: "get",
    path: "/v1/settings/operations/:key",
    summary: "Read an operations setting",
    tag: "Settings",
    scope: "settings:read",
  },
  {
    method: "put",
    path: "/v1/settings/operations/:key",
    summary: "Update an operations setting",
    tag: "Settings",
    scope: "settings:write",
  },
  {
    method: "get",
    path: "/v1/system/performance",
    summary: "System performance: requests, errors, latency, backlogs",
    tag: "Analytics",
    scope: "reports:read",
  },
  {
    method: "get",
    path: "/v1/analytics/modules",
    summary: "Analysis for every module",
    tag: "Analytics",
    scope: "reports:read",
  },
];

/** JSON Schema 2020-12 (OpenAPI 3.1's dialect) of what a client sends. */
function schemaOf(schema: ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, { io: "input" }) as Record<string, unknown>;
  return json;
}

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description: string };
  servers: { url: string }[];
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> };
}

/** Builds the OpenAPI 3.1 document from {@link ROUTE_REGISTRY}. */
export function buildOpenApiDocument(): OpenApiDocument {
  const paths: Record<string, Record<string, unknown>> = {};

  for (const route of ROUTE_REGISTRY) {
    const pathItem = (paths[route.path] ??= {});
    const operation: Record<string, unknown> = {
      summary: route.summary,
      tags: [route.tag],
      operationId: `${route.method}_${route.path.replace(/[^a-zA-Z0-9]+/g, "_")}`,
    };
    if (route.public) {
      operation.security = [];
    } else {
      operation.security = [{ bearerAuth: [] }, { apiKey: [] }];
      if (route.scope) {
        operation["x-required-scope"] = route.scope;
      }
    }
    const parameters: unknown[] = [];
    for (const match of route.path.matchAll(/:([a-zA-Z0-9_]+)/g)) {
      parameters.push({
        name: match[1],
        in: "path",
        required: true,
        schema: { type: "string" },
      });
    }
    if (parameters.length > 0) {
      operation.parameters = parameters;
    }
    if (route.query) {
      operation.parameters = [
        ...(parameters as unknown[]),
        {
          name: "query",
          in: "query",
          required: false,
          content: {
            "application/json": { schema: schemaOf(route.query) },
          },
        },
      ];
    }
    if (route.body) {
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: schemaOf(route.body) } },
      };
    }
    operation.responses = {
      "200": {
        description: "Success",
        ...(route.response
          ? {
              content: {
                "application/json": { schema: schemaOf(route.response) },
              },
            }
          : {}),
      },
      default: {
        description: "RFC 7807 problem response",
        content: {
          "application/problem+json": {
            schema: {
              type: "object",
              required: ["type", "title", "status"],
              properties: {
                type: { type: "string" },
                title: { type: "string" },
                status: { type: "integer" },
                detail: { type: "string" },
                instance: { type: "string" },
                requestId: { type: "string" },
              },
            },
          },
        },
      },
    };
    pathItem[route.method] = operation;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "SATURN API",
      version: "1.0.0",
      description:
        "Multi-tenant e-commerce operations API: catalog, inventory, orders, shipments and exceptions.",
    },
    servers: [{ url: "http://localhost:3001" }],
    paths,
    components: {
      schemas: {},
    },
  };
}

/** Every route path in the registry — used by the CI coverage check. */
export function registryPaths(): string[] {
  return ROUTE_REGISTRY.map((r) => `${r.method.toUpperCase()} ${r.path}`);
}
