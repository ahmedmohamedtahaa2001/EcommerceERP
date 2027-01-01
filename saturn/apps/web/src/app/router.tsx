import { createBrowserRouter, redirect } from "react-router-dom";

import { RouteErrorScreen } from "../components/ErrorScreen";

import { AppShell } from "../layout/AppShell";
import { ProtectedRoute } from "../layout/ProtectedRoute";

/**
 * Complete route table from UI_PLAN §7. Every page is lazy-loaded via React
 * Router's native `lazy` route property (NOT React.lazy + `element`), so
 * code-splitting happens inside a transition and never suspends during
 * synchronous input (which is what triggered the "component suspended while
 * responding to synchronous input" crash). Page agents replace file contents
 * (named exports) — never these routes.
 */

// Vite needs statically analyzable dynamic imports for code-splitting, so we
// list each import explicitly (Vite splits on literal import() paths).
const lazyImports = {
  LoginPage: () =>
    import("../pages/auth/LoginPage").then((m) => ({ Component: m.LoginPage })),
  DashboardPage: () =>
    import("../pages/dashboard/DashboardPage").then((m) => ({
      Component: m.DashboardPage,
    })),
  ReturnsPage: () =>
    import("../pages/returns/ReturnsPage").then((m) => ({
      Component: m.ReturnsPage,
    })),
  StockCountsPage: () =>
    import("../pages/inventory/StockCountsPage").then((m) => ({
      Component: m.StockCountsPage,
    })),
  CodReconciliationPage: () =>
    import("../pages/finance/CodReconciliationPage").then((m) => ({
      Component: m.CodReconciliationPage,
    })),
  CashPage: () =>
    import("../pages/finance/CashPage").then((m) => ({
      Component: m.CashPage,
    })),
  SupplierBillsPage: () =>
    import("../pages/finance/SupplierBillsPage").then((m) => ({
      Component: m.SupplierBillsPage,
    })),
  RolesPage: () =>
    import("../pages/users/RolesPage").then((m) => ({
      Component: m.RolesPage,
    })),
  AccessPolicyPage: () =>
    import("../pages/users/AccessPolicyPage").then((m) => ({
      Component: m.AccessPolicyPage,
    })),
  SupplierBalancesPage: () =>
    import("../pages/finance/SupplierBalancesPage").then((m) => ({
      Component: m.SupplierBalancesPage,
    })),
  SupplierAccountPage: () =>
    import("../pages/finance/SupplierAccountPage").then((m) => ({
      Component: m.SupplierAccountPage,
    })),
  MoneyPage: () =>
    import("../pages/finance/MoneyPage").then((m) => ({
      Component: m.MoneyPage,
    })),
  CostsPage: () =>
    import("../pages/finance/CostsPage").then((m) => ({
      Component: m.CostsPage,
    })),
  AlertsPage: () =>
    import("../pages/alerts/AlertsPage").then((m) => ({
      Component: m.AlertsPage,
    })),
  ConfirmationsPage: () =>
    import("../pages/confirmations/ConfirmationsPage").then((m) => ({
      Component: m.ConfirmationsPage,
    })),
  DeliveryPage: () =>
    import("../pages/delivery/DeliveryPage").then((m) => ({
      Component: m.DeliveryPage,
    })),
  LeadsPage: () =>
    import("../pages/leads/LeadsPage").then((m) => ({
      Component: m.LeadsPage,
    })),
  WarehousePage: () =>
    import("../pages/warehouse/WarehousePage").then((m) => ({
      Component: m.WarehousePage,
    })),
  HandoversPage: () =>
    import("../pages/warehouse/HandoversPage").then((m) => ({
      Component: m.HandoversPage,
    })),
  HandoverPage: () =>
    import("../pages/warehouse/HandoverPage").then((m) => ({
      Component: m.HandoverPage,
    })),
  PerformancePage: () =>
    import("../pages/performance/PerformancePage").then((m) => ({
      Component: m.PerformancePage,
    })),
  OrdersPage: () =>
    import("../pages/orders/OrdersPage").then((m) => ({
      Component: m.OrdersPage,
    })),
  ReportsPage: () =>
    import("../pages/reports/ReportsPage").then((m) => ({
      Component: m.ReportsPage,
    })),
  PlatformPage: () =>
    import("../pages/platform/PlatformPage").then((m) => ({
      Component: m.PlatformPage,
    })),
  PlatformStorePage: () =>
    import("../pages/platform/PlatformStorePage").then((m) => ({
      Component: m.PlatformStorePage,
    })),
  UsersPage: () =>
    import("../pages/users/UsersPage").then((m) => ({
      Component: m.UsersPage,
    })),
  BulkPage: () =>
    import("../pages/bulk/BulkPage").then((m) => ({
      Component: m.BulkPage,
    })),
  ExportsPage: () =>
    import("../pages/exports/ExportsPage").then((m) => ({
      Component: m.ExportsPage,
    })),
  NewOrderPage: () =>
    import("../pages/orders/NewOrderPage").then((m) => ({
      Component: m.NewOrderPage,
    })),
  OrderDetailPage: () =>
    import("../pages/orders/OrderDetailPage").then((m) => ({
      Component: m.OrderDetailPage,
    })),
  ExceptionsPage: () =>
    import("../pages/exceptions/ExceptionsPage").then((m) => ({
      Component: m.ExceptionsPage,
    })),
  ProductsPage: () =>
    import("../pages/products/ProductsPage").then((m) => ({
      Component: m.ProductsPage,
    })),
  ProductDetailPage: () =>
    import("../pages/products/ProductDetailPage").then((m) => ({
      Component: m.ProductDetailPage,
    })),
  ProductImportPage: () =>
    import("../pages/products/ProductImportPage").then((m) => ({
      Component: m.ProductImportPage,
    })),
  AvailabilityPage: () =>
    import("../pages/inventory/AvailabilityPage").then((m) => ({
      Component: m.AvailabilityPage,
    })),
  MovementsPage: () =>
    import("../pages/inventory/MovementsPage").then((m) => ({
      Component: m.MovementsPage,
    })),
  AdjustmentsPage: () =>
    import("../pages/inventory/AdjustmentsPage").then((m) => ({
      Component: m.AdjustmentsPage,
    })),
  TransfersPage: () =>
    import("../pages/inventory/TransfersPage").then((m) => ({
      Component: m.TransfersPage,
    })),
  ReservationsPage: () =>
    import("../pages/inventory/ReservationsPage").then((m) => ({
      Component: m.ReservationsPage,
    })),
  LocationsPage: () =>
    import("../pages/inventory/LocationsPage").then((m) => ({
      Component: m.LocationsPage,
    })),
  CustomersPage: () =>
    import("../pages/customers/CustomersPage").then((m) => ({
      Component: m.CustomersPage,
    })),
  NewCustomerPage: () =>
    import("../pages/customers/NewCustomerPage").then((m) => ({
      Component: m.NewCustomerPage,
    })),
  CustomerDetailPage: () =>
    import("../pages/customers/CustomerDetailPage").then((m) => ({
      Component: m.CustomerDetailPage,
    })),
  AnalyticsPage: () =>
    import("../pages/analytics/AnalyticsPage").then((m) => ({
      Component: m.AnalyticsPage,
    })),
  AuditLogPage: () =>
    import("../pages/admin/AuditLogPage").then((m) => ({
      Component: m.AuditLogPage,
    })),
  ApiKeysPage: () =>
    import("../pages/admin/ApiKeysPage").then((m) => ({
      Component: m.ApiKeysPage,
    })),
  SettingsPage: () =>
    import("../pages/admin/SettingsPage").then((m) => ({
      Component: m.SettingsPage,
    })),
  PurchasingPage: () =>
    import("../pages/purchasing/PurchasingPage").then((m) => ({ Component: m.PurchasingPage })),
  ManufacturingOverviewPage: () =>
    import("../pages/manufacturing/ManufacturingOverviewPage").then((m) => ({ Component: m.ManufacturingOverviewPage })),
  ManufacturingOrdersPage: () =>
    import("../pages/manufacturing/ManufacturingOrdersPage").then((m) => ({ Component: m.ManufacturingOrdersPage })),
  ManufacturingOrderPage: () =>
    import("../pages/manufacturing/ManufacturingOrderPage").then((m) => ({ Component: m.ManufacturingOrderPage })),
  ManufacturingPlanningPage: () =>
    import("../pages/manufacturing/PlanningPage").then((m) => ({ Component: m.PlanningPage })),
  ManufacturingEngineeringPage: () =>
    import("../pages/manufacturing/EngineeringPage").then((m) => ({ Component: m.EngineeringPage })),
  ManufacturingSetupPage: () =>
    import("../pages/manufacturing/SetupPage").then((m) => ({ Component: m.SetupPage })),
  ShopFloorPage: () =>
    import("../pages/manufacturing/ShopFloorPage").then((m) => ({ Component: m.ShopFloorPage })),
  ScanPage: () => import("../pages/manufacturing/ScanPage").then((m) => ({ Component: m.ScanPage })),
  LineBoardPage: () => import("../pages/manufacturing/LineBoardPage").then((m) => ({ Component: m.LineBoardPage })),
  PeoplePage: () => import("../pages/manufacturing/PeoplePage").then((m) => ({ Component: m.PeoplePage })),
  CuttingPage: () => import("../pages/manufacturing/CuttingPage").then((m) => ({ Component: m.CuttingPage })),
  BundleTicketsPage: () =>
    import("../pages/manufacturing/BundleTicketsPage").then((m) => ({ Component: m.BundleTicketsPage })),
  MaterialsStorePage: () =>
    import("../pages/manufacturing/MaterialsStorePage").then((m) => ({ Component: m.MaterialsStorePage })),
  AutomationsPage: () =>
    import("../pages/automations/AutomationsPage").then((m) => ({ Component: m.AutomationsPage })),
  FlowEditorPage: () =>
    import("../pages/automations/flows/FlowEditorPage").then((m) => ({ Component: m.FlowEditorPage })),
  FlowRunsPage: () =>
    import("../pages/automations/flows/RunsPage").then((m) => ({ Component: m.RunsPage })),
  FlowRunPage: () =>
    import("../pages/automations/flows/RunPage").then((m) => ({ Component: m.RunPage })),
  InboxPage: () =>
    import("../pages/inbox/InboxPage").then((m) => ({ Component: m.InboxPage })),
  SupportPage: () =>
    import("../pages/support/SupportPage").then((m) => ({ Component: m.SupportPage })),
  CustomerInsightsPage: () =>
    import("../pages/customers/CustomerInsightsPage").then((m) => ({ Component: m.CustomerInsightsPage })),
  HeldOrdersPage: () =>
    import("../pages/orders/HeldOrdersPage").then((m) => ({ Component: m.HeldOrdersPage })),
  OrdersBoardPage: () =>
    import("../pages/fulfillment/OrdersBoardPage").then((m) => ({ Component: m.OrdersBoardPage })),
  FulfillmentPage: () =>
    import("../pages/fulfillment/FulfillmentPage").then((m) => ({ Component: m.FulfillmentPage })),
  QuotesPage: () =>
    import("../pages/sales/QuotesPage").then((m) => ({ Component: m.QuotesPage })),
  ApprovalsPage: () =>
    import("../pages/sales/ApprovalsPage").then((m) => ({ Component: m.ApprovalsPage })),
  MorningReportPage: () =>
    import("../pages/sales/MorningReportPage").then((m) => ({ Component: m.MorningReportPage })),
  ReportLibraryPage: () =>
    import("../pages/report-library/ReportLibraryPage").then((m) => ({
      Component: m.ReportLibraryPage,
    })),
  ToShipPage: () =>
    import("../pages/shipping/ToShipPage").then((m) => ({
      Component: m.ToShipPage,
    })),
  ConnectionsPage: () =>
    import("../pages/connections/ConnectionsPage").then((m) => ({
      Component: m.ConnectionsPage,
    })),
  IntegrationHealthPage: () =>
    import("../pages/integrations/health/IntegrationHealthPage").then((m) => ({
      Component: m.IntegrationHealthPage,
    })),
  ProviderHealthPage: () =>
    import("../pages/integrations/health/ProviderHealthPage").then((m) => ({
      Component: m.ProviderHealthPage,
    })),
  IntegrationsPage: () =>
    import("../pages/integrations/IntegrationsPage").then((m) => ({
      Component: m.IntegrationsPage,
    })),
  ColorExplorerPage: () =>
    import("../pages/design-system/ColorExplorerPage").then((m) => ({
      Component: m.ColorExplorerPage,
    })),
  TrackPage: () =>
    import("../pages/tracking/TrackPage").then((m) => ({
      Component: m.TrackPage,
    })),
  NotFoundPage: () =>
    import("../pages/system/NotFoundPage").then((m) => ({
      Component: m.NotFoundPage,
    })),
};

export const router = createBrowserRouter([
  {
    path: "/login",
    lazy: lazyImports.LoginPage,
    errorElement: <RouteErrorScreen />,
  },
  {
    path: "/track",
    lazy: lazyImports.TrackPage,
    errorElement: <RouteErrorScreen />,
  },
  {
    path: "/",
    element: (
      <ProtectedRoute>
        <AppShell />
      </ProtectedRoute>
    ),
    // The shell itself failed: full-screen error.
    errorElement: <RouteErrorScreen />,
    children: [
      {
        // A page failed to load or draw: the error shows inside the shell,
        // so the sidebar and navigation keep working.
        errorElement: <RouteErrorScreen />,
        children: [
      { index: true, lazy: lazyImports.DashboardPage },
      { path: "orders", lazy: lazyImports.OrdersPage },
      { path: "returns", lazy: lazyImports.ReturnsPage },
      { path: "delivery", lazy: lazyImports.DeliveryPage },
      { path: "confirmations", lazy: lazyImports.ConfirmationsPage },
      { path: "alerts", lazy: lazyImports.AlertsPage },
      { path: "shipping", lazy: lazyImports.ToShipPage },
      { path: "reports/library", lazy: lazyImports.ReportLibraryPage },
      { path: "quotes", lazy: lazyImports.QuotesPage },
      { path: "fulfillment", lazy: lazyImports.FulfillmentPage },
      { path: "approvals", lazy: lazyImports.ApprovalsPage },
      { path: "reports/morning", lazy: lazyImports.MorningReportPage },
      { path: "finance/money", lazy: lazyImports.MoneyPage },
      { path: "finance/costs", lazy: lazyImports.CostsPage },
      { path: "finance/cod", lazy: lazyImports.CodReconciliationPage },
      { path: "finance/cash", lazy: lazyImports.CashPage },
      { path: "supplier-bills", lazy: lazyImports.SupplierBillsPage },
      { path: "users/access", lazy: lazyImports.AccessPolicyPage },
      { path: "users/roles", lazy: lazyImports.RolesPage },
      { path: "finance/suppliers", lazy: lazyImports.SupplierBalancesPage },
      { path: "finance/suppliers/:id", lazy: lazyImports.SupplierAccountPage },
      { path: "leads", lazy: lazyImports.LeadsPage },
      { path: "performance", lazy: lazyImports.PerformancePage },
      { path: "warehouse", lazy: lazyImports.WarehousePage },
      { path: "warehouse/handovers", lazy: lazyImports.HandoversPage },
      { path: "warehouse/handovers/:handoverId", lazy: lazyImports.HandoverPage },
      { path: "orders/board", lazy: lazyImports.OrdersBoardPage },
      { path: "orders/held", lazy: lazyImports.HeldOrdersPage },
      { path: "orders/new", lazy: lazyImports.NewOrderPage },
      { path: "orders/:orderId", lazy: lazyImports.OrderDetailPage },
      { path: "exceptions", lazy: lazyImports.ExceptionsPage },
      { path: "products", lazy: lazyImports.ProductsPage },
      { path: "products/import", lazy: lazyImports.ProductImportPage },
      { path: "products/:productId", lazy: lazyImports.ProductDetailPage },
      { path: "inventory/availability", lazy: lazyImports.AvailabilityPage },
      { path: "inventory/movements", lazy: lazyImports.MovementsPage },
      { path: "inventory/counts", lazy: lazyImports.StockCountsPage },
      { path: "inventory/adjustments", lazy: lazyImports.AdjustmentsPage },
      { path: "inventory/transfers", lazy: lazyImports.TransfersPage },
      { path: "inventory/reservations", lazy: lazyImports.ReservationsPage },
      { path: "inventory/locations", lazy: lazyImports.LocationsPage },
      { path: "customers", lazy: lazyImports.CustomersPage },
      { path: "exports", lazy: lazyImports.ExportsPage },
      { path: "bulk", lazy: lazyImports.BulkPage },
      { path: "users", lazy: lazyImports.UsersPage },
      { path: "platform", lazy: lazyImports.PlatformPage },
      { path: "platform/:storeId", lazy: lazyImports.PlatformStorePage },
      { path: "reports", lazy: lazyImports.ReportsPage },
      { path: "customers/insights", lazy: lazyImports.CustomerInsightsPage },
      { path: "inbox", lazy: lazyImports.InboxPage },
      { path: "support", lazy: lazyImports.SupportPage },
      { path: "automations", lazy: lazyImports.AutomationsPage },
      { path: "automations/flows/:flowId", lazy: lazyImports.FlowEditorPage },
      { path: "automations/runs", lazy: lazyImports.FlowRunsPage },
      { path: "automations/runs/:runId", lazy: lazyImports.FlowRunPage },
      { path: "purchasing", lazy: lazyImports.PurchasingPage },
      { path: "manufacturing", lazy: lazyImports.ManufacturingOverviewPage },
      { path: "manufacturing/orders", lazy: lazyImports.ManufacturingOrdersPage },
      { path: "manufacturing/orders/:moId", lazy: lazyImports.ManufacturingOrderPage },
      { path: "manufacturing/planning", lazy: lazyImports.ManufacturingPlanningPage },
      { path: "manufacturing/engineering", lazy: lazyImports.ManufacturingEngineeringPage },
      { path: "manufacturing/setup", lazy: lazyImports.ManufacturingSetupPage },
      { path: "manufacturing/floor", lazy: lazyImports.ShopFloorPage },
      { path: "manufacturing/materials", lazy: lazyImports.MaterialsStorePage },
      { path: "manufacturing/cutting", lazy: lazyImports.CuttingPage },
      { path: "manufacturing/scan", lazy: lazyImports.ScanPage },
      { path: "manufacturing/lines", lazy: lazyImports.LineBoardPage },
      { path: "manufacturing/people", lazy: lazyImports.PeoplePage },
      { path: "manufacturing/lays/:layId/tickets", lazy: lazyImports.BundleTicketsPage },
      { path: "customers/new", lazy: lazyImports.NewCustomerPage },
      { path: "customers/:customerId", lazy: lazyImports.CustomerDetailPage },
      { path: "analytics", lazy: lazyImports.AnalyticsPage },
      { path: "audit", lazy: lazyImports.AuditLogPage },
      { path: "api-keys", lazy: lazyImports.ApiKeysPage },
      { path: "settings", lazy: lazyImports.SettingsPage },
      // Retired: its starter automations never ran. The working ones are on /automations.
      { path: "agents", loader: () => redirect("/automations") },
      { path: "design/colors", lazy: lazyImports.ColorExplorerPage },
      { path: "integrations", lazy: lazyImports.IntegrationsPage },
      { path: "integrations/health", lazy: lazyImports.IntegrationHealthPage },
      { path: "integrations/health/:provider", lazy: lazyImports.ProviderHealthPage },
      { path: "connections", lazy: lazyImports.ConnectionsPage },
      { path: "*", lazy: lazyImports.NotFoundPage },
        ],
      },
    ],
  },
]);
