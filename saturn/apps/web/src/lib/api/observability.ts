import { apiFetch } from "./client";

/** Mirrors apps/api/src/observability (system performance and module analysis). */
export interface RouteStats {
  route: string;
  count: number;
  clientErrors: number;
  serverErrors: number;
  errorRate: number | null;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface SystemPerformance {
  process: { startedAt: string; uptimeSeconds: number; note: string };
  requests: { requests: number; clientErrors: number; serverErrors: number; errorRate: number | null };
  routes: RouteStats[];
  backlog: { outboxUnpublished: number; oldestUnpublishedSeconds: number | null; dlqOpen: number };
  health: SystemHealth;
}

export interface SystemHealth {
  outboxLagSeconds: { avg: number | null; p95: number | null; sampleSize: number };
  webhookLagSeconds: { avg: number | null; p95: number | null; sampleSize: number };
  pendingWebhooks: number;
  oldestPendingWebhookSeconds: number | null;
  connectors: {
    shopify: { connections: number; active: number; withTestError: number };
    bosta: { connections: number; active: number; lastSyncedAt: string | null; withSyncError: number };
  };
}

export interface ModuleAnalytics {
  generatedAt: string;
  health: SystemHealth;
  orders: { total: number; last24h: number; byStatus: Record<string, number> };
  inventory: { onHandUnits: number; reservedUnits: number; locations: number };
  returns: { open: number; refundsPendingApproval: number; closedLast30d: number };
  leads: { open: number; won: number; lost: number; winRate: number | null };
  tickets: { open: number; overdue: number };
  shipments: { total: number; inTransit: number; delivered: number; exceptions: number };
  exceptions: { open: number; overdue: number };
  cod: { pendingCollectionMinor: number; collectedLast30dMinor: number };
  warehouse: { openPickBatches: number; packedLast24h: number; handedOverLast24h: number };
  backlog: { outboxUnpublished: number; oldestUnpublishedSeconds: number | null; dlqOpen: number };
  customers: { total: number; newLast30d: number; withOrders: number; repeatCustomers: number; repeatRate: number | null };
  products: { total: number; byStatus: Record<string, number>; variants: number; variantsWithoutBarcode: number; variantsWithZeroPrice: number };
  suppliers: { total: number; backup: number; purchaseOrdersOpen: number; purchaseOrdersOverdue: number; openValueMinor: number; byPurchaseOrderStatus: Record<string, number> };
  settings: { operationsSettingsConfigured: number; activeMembers: number; inactiveMembers: number; membersByRole: Record<string, number> };
  audit: { last24h: number; last7d: number; distinctActors7d: number; topActions7d: { action: string; count: number }[] };
  integrations: { shopifyConnectionsActive: number; shopifyImportsByStatus: Record<string, number>; bostaConnectionsActive: number; bostaConnectionsWithError: number; webhookSubscriptions: number; webhookDeliveriesByStatus: Record<string, number> };
}

export const getSystemPerformance = () => apiFetch<SystemPerformance>("/v1/system/performance");
export const getModuleAnalytics = () => apiFetch<ModuleAnalytics>("/v1/analytics/modules");
