export type NavIconKey =
  | "dashboard"
  | "cart"
  | "alert"
  | "boxes"
  | "swap"
  | "clipboard"
  | "bookmark"
  | "pin"
  | "package"
  | "upload"
  | "download"
  | "users"
  | "chart"
  | "scroll"
  | "key"
  | "settings"
  | "bot"
  | "truck"
  | "returns"
  | "trend"
  | "file"
  | "check"
  | "phone"
  | "layers"
  | "warehouse"
  | "tag"
  | "support"
  | "wallet"
  | "sparkles"
  | "shield"
  | "plug"
  | "inbox";

export interface NavItem {
  /** i18n key for the label. */
  labelKey: string;
  to: string;
  icon: NavIconKey;
  /** Permission needed to see the item. Absent means every signed-in user sees it. */
  permission?: string;
}

export interface NavSection {
  /** i18n key for the section heading. */
  labelKey: string;
  items: NavItem[];
}

/** Sidebar navigation structure (UI_PLAN §6), in display order. */
export const NAV_SECTIONS: readonly NavSection[] = [
  {
    labelKey: "nav.section.overview",
    items: [
      { labelKey: "nav.dashboard", to: "/", icon: "dashboard" },
    ],
  },
  {
    labelKey: "nav.section.sales",
    items: [
      {
        labelKey: "nav.orders",
        to: "/orders",
        icon: "cart",
        permission: "orders:read",
      },
      {
        labelKey: "nav.confirmations",
        to: "/confirmations",
        icon: "phone",
        permission: "orders:read",
      },
      {
        labelKey: "nav.quotes",
        to: "/quotes",
        icon: "file",
        permission: "orders:read",
      },
      {
        labelKey: "nav.approvals",
        to: "/approvals",
        icon: "check",
        permission: "orders:read",
      },
      {
        labelKey: "nav.leads",
        to: "/leads",
        icon: "inbox",
        permission: "orders:read",
      },
      {
        labelKey: "nav.exceptions",
        to: "/exceptions",
        icon: "alert",
        permission: "orders:read",
      },
      {
        labelKey: "nav.alerts",
        to: "/alerts",
        icon: "alert",
        permission: "orders:read",
      },
    ],
  },
  {
    labelKey: "nav.section.fulfillment",
    items: [
      {
        labelKey: "nav.toShip",
        to: "/shipping",
        icon: "package",
        permission: "orders:read",
      },
      {
        labelKey: "nav.warehouse",
        to: "/warehouse",
        icon: "warehouse",
        permission: "inventory:write",
      },
      {
        labelKey: "nav.delivery",
        to: "/delivery",
        icon: "truck",
        permission: "orders:read",
      },
      {
        labelKey: "nav.returns",
        to: "/returns",
        icon: "returns",
        permission: "orders:read",
      },
      {
        labelKey: "nav.fulfillment",
        to: "/fulfillment",
        icon: "trend",
        permission: "orders:read",
      },
    ],
  },
  {
    labelKey: "nav.section.catalog",
    items: [
      {
        labelKey: "nav.products",
        to: "/products",
        icon: "tag",
        permission: "products:read",
      },
      {
        labelKey: "nav.productImport",
        to: "/products/import",
        icon: "upload",
        permission: "products:write",
      },
      {
        labelKey: "nav.bulk",
        to: "/bulk",
        icon: "layers",
        permission: "products:write",
      },
    ],
  },
  {
    labelKey: "nav.section.inventory",
    items: [
      {
        labelKey: "nav.availability",
        to: "/inventory/availability",
        icon: "boxes",
        permission: "inventory:read",
      },
      {
        labelKey: "nav.movements",
        to: "/inventory/movements",
        icon: "layers",
        permission: "inventory:read",
      },
      {
        labelKey: "nav.counts",
        to: "/inventory/counts",
        icon: "clipboard",
        permission: "inventory:read",
      },
      {
        labelKey: "nav.adjustments",
        to: "/inventory/adjustments",
        icon: "clipboard",
        permission: "inventory:write",
      },
      {
        labelKey: "nav.transfers",
        to: "/inventory/transfers",
        icon: "swap",
        permission: "inventory:write",
      },
      {
        labelKey: "nav.reservations",
        to: "/inventory/reservations",
        icon: "bookmark",
        permission: "inventory:read",
      },
      {
        labelKey: "nav.locations",
        to: "/inventory/locations",
        icon: "pin",
        permission: "inventory:read",
      },
      {
        labelKey: "nav.purchasing",
        to: "/purchasing",
        icon: "cart",
        permission: "inventory:read",
      },
    ],
  },
  {
    labelKey: "nav.section.customers",
    items: [
      {
        labelKey: "nav.customers",
        to: "/customers",
        icon: "users",
        permission: "customers:read",
      },
      {
        labelKey: "nav.customerInsights",
        to: "/customers/insights",
        icon: "sparkles",
        permission: "customers:read",
      },
      {
        labelKey: "nav.inbox",
        to: "/inbox",
        icon: "inbox",
        permission: "customers:read",
      },
      {
        labelKey: "nav.support",
        to: "/support",
        icon: "support",
        permission: "orders:read",
      },
    ],
  },
  {
    labelKey: "nav.section.money",
    items: [
      {
        labelKey: "nav.money",
        to: "/finance/money",
        icon: "wallet",
        permission: "finance:read",
      },
      {
        labelKey: "nav.costs",
        to: "/finance/costs",
        icon: "file",
        permission: "finance:read",
      },
      {
        labelKey: "nav.cod",
        to: "/finance/cod",
        icon: "wallet",
        permission: "finance:read",
      },
      {
        labelKey: "nav.cash",
        to: "/finance/cash",
        icon: "wallet",
        permission: "finance:read",
      },
      {
        labelKey: "nav.supplierBalances",
        to: "/finance/suppliers",
        icon: "wallet",
        permission: "finance:read",
      },
      {
        labelKey: "nav.supplierBills",
        to: "/supplier-bills",
        icon: "file",
        permission: "supplier_bills:read",
      },
    ],
  },
  {
    labelKey: "nav.section.analytics",
    items: [
      {
        labelKey: "nav.analytics",
        to: "/analytics",
        icon: "chart",
        permission: "reports:read",
      },
      {
        labelKey: "nav.reports",
        to: "/reports",
        icon: "trend",
        permission: "reports:read",
      },
      {
        // For who works on orders; making flows is under Administration.
        labelKey: "nav.flowRuns",
        to: "/automations/runs",
        icon: "bot",
        permission: "orders:read",
      },
      {
        labelKey: "nav.morningReport",
        to: "/reports/morning",
        icon: "scroll",
        permission: "settings:write",
      },
      {
        labelKey: "nav.reportLibrary",
        to: "/reports/library",
        icon: "file",
        permission: "reports:read",
      },
      {
        labelKey: "nav.exports",
        to: "/exports",
        icon: "download",
        permission: "orders:read",
      },
    ],
  },
  {
    labelKey: "nav.section.manufacturing",
    items: [
      { labelKey: "nav.mfg.overview", to: "/manufacturing", icon: "dashboard", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.floor", to: "/manufacturing/floor", icon: "check", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.scan", to: "/manufacturing/scan", icon: "tag", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.lines", to: "/manufacturing/lines", icon: "trend", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.orders", to: "/manufacturing/orders", icon: "clipboard", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.planning", to: "/manufacturing/planning", icon: "chart", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.materials", to: "/manufacturing/materials", icon: "layers", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.cutting", to: "/manufacturing/cutting", icon: "boxes", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.engineering", to: "/manufacturing/engineering", icon: "file", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.people", to: "/manufacturing/people", icon: "users", permission: "manufacturing:read" },
      { labelKey: "nav.mfg.setup", to: "/manufacturing/setup", icon: "settings", permission: "manufacturing:read" },
    ],
  },
  {
    labelKey: "nav.section.admin",
    items: [
      {
        labelKey: "nav.users",
        to: "/users",
        icon: "users",
        permission: "users:read",
      },
      {
        labelKey: "nav.settings",
        to: "/settings",
        icon: "settings",
        permission: "settings:read",
      },
      {
        labelKey: "nav.integrations",
        to: "/integrations",
        icon: "plug",
        permission: "settings:write",
      },
      {
        labelKey: "nav.connections",
        to: "/connections",
        icon: "plug",
        permission: "settings:write",
      },
      {
        labelKey: "nav.apiKeys",
        to: "/api-keys",
        icon: "key",
        permission: "api_keys:read",
      },
      {
        labelKey: "nav.audit",
        to: "/audit",
        icon: "shield",
        permission: "audit:read",
      },
      {
        labelKey: "nav.performance",
        to: "/performance",
        icon: "trend",
        permission: "reports:read",
      },
      {
        labelKey: "nav.recipes",
        to: "/automations",
        icon: "bot",
        permission: "settings:write",
      },
      // Read-only design reference. Listed for people who can see Settings
      // (a person with no permissions keeps a dashboard-only menu).
      {
        labelKey: "nav.colors",
        to: "/design/colors",
        icon: "layers",
        permission: "settings:read",
      },
    ],
  },
];

export const PLATFORM_NAV_SECTIONS: readonly NavSection[] = [
  {
    labelKey: "nav.section.platform",
    items: [{ labelKey: "nav.platform", to: "/platform", icon: "settings" }],
  },
] as const;

/** The menu for this session: the platform menu for an administrator, else the business menu. */
export function navSectionsFor(platformAdmin: boolean | undefined): readonly NavSection[] {
  return platformAdmin ? PLATFORM_NAV_SECTIONS : NAV_SECTIONS;
}

/** Keeps only the items the person's permissions allow, and drops sections left empty. */
export function visibleNavSections(
  sections: readonly NavSection[],
  permissions: readonly string[],
): NavSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter(
        (item) =>
          item.permission === undefined ||
          permissions.includes(item.permission),
      ),
    }))
    .filter((section) => section.items.length > 0);
}

/**
 * The permission a page needs, taken from the most specific menu entry the
 * path falls under (so /finance/costs needs what "Costs" needs). Undefined
 * means any signed-in user may open it.
 */
export function requiredPermissionFor(
  path: string,
  sections: readonly NavSection[] = NAV_SECTIONS,
): string | undefined {
  // Reached from an order: what an automation did with it, not its settings.
  // What automation did with orders is for whoever sees the orders; making flows is not.
  if (path === "/automations/runs" || path.startsWith("/automations/runs/")) return "orders:read";
  let best: NavItem | undefined;
  for (const item of sections.flatMap((s) => s.items)) {
    if (item.to === "/") continue;
    const matches = path === item.to || path.startsWith(`${item.to}/`);
    if (matches && (!best || item.to.length > best.to.length)) best = item;
  }
  return best?.permission;
}

/** Label of the per-role section that sits at the top of the menu. */
export const MY_WORK_SECTION_KEY = "nav.section.myWork";

/**
 * Puts the role's daily screens first, under "My work", in the role's order,
 * and removes them from their usual sections (sections left empty are
 * dropped). Pass sections already filtered by `visibleNavSections`, so a
 * focus path the person can't open never appears.
 */
export function workspaceNavSections(
  visible: readonly NavSection[],
  focus: readonly string[],
): NavSection[] {
  const byPath = new Map(visible.flatMap((section) => section.items).map((item) => [item.to, item]));
  const mine = focus.flatMap((to) => {
    const item = byPath.get(to);
    return item ? [item] : [];
  });
  if (mine.length === 0) return [...visible];
  const taken = new Set(mine.map((item) => item.to));
  const rest = visible
    .map((section) => ({ ...section, items: section.items.filter((item) => !taken.has(item.to)) }))
    .filter((section) => section.items.length > 0);
  return [{ labelKey: MY_WORK_SECTION_KEY, items: mine }, ...rest];
}
