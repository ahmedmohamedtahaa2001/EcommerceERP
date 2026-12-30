/**
 * What the console looks like for each role: its home page, its "My work"
 * menu, its quick actions and its layout. Fixed in code (owner decision,
 * 2026-12-13); the same permission checks still apply on top, so a role never
 * sees an item its permissions don't allow.
 *
 * This is UI shaping only. The API decides what each person may do.
 */

/** SATURN's roles (mirrors `packages/domain/src/rbac.ts` ROLES). */
export const WORKSPACE_ROLES = [
  "owner",
  "manager",
  "warehouse_supervisor",
  "sales_agent",
  "warehouse",
  "finance",
  "support",
  "viewer",
  "production_manager",
  "production_supervisor",
  "production_operator",
  "customer_service",
  "supervisor",
  "finance_manager",
  "procurement",
] as const;

export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/**
 * "business": the full dashboard (KPIs, sales, attention panel).
 * "work": the person's daily screens as tiles, then the order panels.
 */
export type HomeKind = "business" | "work";

/**
 * "desk": dense office layout. "floor": larger touch targets and roomier rows
 * for tablets and phones in the warehouse.
 */
export type LayoutKind = "desk" | "floor";

export type QuickActionId =
  | "newOrder"
  | "findCustomer"
  | "pickPack"
  | "toShip"
  | "codReconcile"
  | "openTickets"
  | "receiveStock"
  | "newManufacturingOrder"
  | "shopFloor";

export interface QuickAction {
  id: QuickActionId;
  labelKey: string;
  to: string;
  /** Hidden when the person lacks it (the API refuses anyway). */
  permission: string;
}

export const QUICK_ACTIONS: Readonly<Record<QuickActionId, QuickAction>> = {
  newOrder: { id: "newOrder", labelKey: "work.action.newOrder", to: "/orders/new", permission: "orders:write" },
  findCustomer: { id: "findCustomer", labelKey: "work.action.findCustomer", to: "/customers", permission: "customers:read" },
  pickPack: { id: "pickPack", labelKey: "work.action.pickPack", to: "/warehouse", permission: "inventory:write" },
  toShip: { id: "toShip", labelKey: "work.action.toShip", to: "/shipping", permission: "orders:read" },
  codReconcile: { id: "codReconcile", labelKey: "work.action.codReconcile", to: "/finance/cod", permission: "finance:read" },
  openTickets: { id: "openTickets", labelKey: "work.action.openTickets", to: "/support", permission: "orders:read" },
  receiveStock: { id: "receiveStock", labelKey: "work.action.receiveStock", to: "/purchasing", permission: "inventory:read" },
  newManufacturingOrder: { id: "newManufacturingOrder", labelKey: "work.action.newManufacturingOrder", to: "/manufacturing/planning", permission: "manufacturing:write" },
  shopFloor: { id: "shopFloor", labelKey: "work.action.shopFloor", to: "/manufacturing/floor", permission: "manufacturing:execute" },
};

export interface RoleWorkspace {
  home: HomeKind;
  /** Menu paths (from nav-model) shown first, under "My work", in this order. */
  focus: readonly string[];
  /** In priority order; the first allowed one is the top-bar button. */
  quickActions: readonly QuickActionId[];
  layout: LayoutKind;
}

export const ROLE_WORKSPACES: Readonly<Record<WorkspaceRole, RoleWorkspace>> = {
  owner: {
    home: "business",
    focus: ["/orders", "/exceptions", "/finance/money", "/reports", "/users"],
    quickActions: ["newOrder", "findCustomer"],
    layout: "desk",
  },
  manager: {
    home: "business",
    focus: ["/orders", "/confirmations", "/exceptions", "/shipping", "/approvals", "/reports"],
    quickActions: ["newOrder", "findCustomer", "toShip"],
    layout: "desk",
  },
  warehouse_supervisor: {
    home: "work",
    focus: ["/fulfillment", "/warehouse", "/shipping", "/inventory/availability", "/inventory/transfers", "/purchasing", "/returns"],
    quickActions: ["pickPack", "toShip", "receiveStock"],
    layout: "desk",
  },
  sales_agent: {
    home: "work",
    focus: ["/orders", "/confirmations", "/quotes", "/leads", "/customers", "/exceptions"],
    quickActions: ["newOrder", "findCustomer"],
    layout: "desk",
  },
  warehouse: {
    home: "work",
    focus: ["/warehouse", "/shipping", "/fulfillment", "/returns", "/inventory/availability", "/manufacturing/materials"],
    quickActions: ["pickPack", "toShip"],
    layout: "floor",
  },
  finance: {
    home: "work",
    focus: ["/finance/cod", "/finance/money", "/finance/costs", "/approvals", "/reports"],
    quickActions: ["codReconcile"],
    layout: "desk",
  },
  support: {
    home: "work",
    focus: ["/support", "/customers", "/orders", "/returns", "/delivery"],
    quickActions: ["findCustomer", "openTickets"],
    layout: "desk",
  },
  viewer: {
    home: "work",
    focus: ["/orders", "/reports", "/inventory/availability", "/products"],
    quickActions: [],
    layout: "desk",
  },
  production_manager: {
    home: "work",
    focus: ["/manufacturing", "/manufacturing/orders", "/manufacturing/planning", "/manufacturing/materials", "/manufacturing/cutting", "/manufacturing/floor", "/manufacturing/scan", "/manufacturing/lines", "/manufacturing/people", "/manufacturing/engineering", "/manufacturing/setup"],
    quickActions: ["newManufacturingOrder", "shopFloor"],
    layout: "desk",
  },
  production_supervisor: {
    home: "work",
    focus: ["/manufacturing/floor", "/manufacturing/scan", "/manufacturing/lines", "/manufacturing/cutting", "/manufacturing/orders", "/manufacturing/materials", "/manufacturing/people", "/manufacturing"],
    quickActions: ["shopFloor"],
    layout: "floor",
  },
  production_operator: {
    home: "work",
    focus: ["/manufacturing/floor", "/manufacturing/scan", "/manufacturing/lines"],
    quickActions: ["shopFloor"],
    layout: "floor",
  },
  customer_service: {
    home: "work",
    focus: ["/confirmations", "/orders", "/support", "/customers", "/returns", "/exceptions"],
    quickActions: ["findCustomer", "newOrder", "openTickets"],
    layout: "desk",
  },
  supervisor: {
    home: "work",
    focus: ["/orders", "/confirmations", "/exceptions", "/approvals", "/support", "/shipping"],
    quickActions: ["findCustomer", "newOrder", "openTickets"],
    layout: "desk",
  },
  finance_manager: {
    home: "work",
    focus: ["/supplier-bills", "/finance/suppliers", "/finance/cod", "/finance/money", "/finance/costs", "/reports"],
    quickActions: ["codReconcile"],
    layout: "desk",
  },
  procurement: {
    home: "work",
    focus: ["/supplier-bills", "/purchasing", "/inventory/availability", "/products"],
    quickActions: ["receiveStock"],
    layout: "desk",
  },
};

/** Used for an unknown or missing role: today's console, unchanged. */
export const DEFAULT_WORKSPACE: RoleWorkspace = {
  home: "business",
  focus: [],
  quickActions: ["newOrder"],
  layout: "desk",
};

function isWorkspaceRole(role: string): role is WorkspaceRole {
  return (WORKSPACE_ROLES as readonly string[]).includes(role);
}

export function workspaceFor(role: string | null | undefined): RoleWorkspace {
  return role != null && isWorkspaceRole(role) ? ROLE_WORKSPACES[role] : DEFAULT_WORKSPACE;
}

/** The role's quick actions the person is allowed to use, in priority order. */
export function allowedQuickActions(
  workspace: RoleWorkspace,
  permissions: readonly string[],
): QuickAction[] {
  return workspace.quickActions
    .map((id) => QUICK_ACTIONS[id])
    .filter((action) => permissions.includes(action.permission));
}
