import type { MfgDemandSource, MfgDemandStatus, MfgPriority } from "@saturn/domain";

export interface Demand {
  id: string;
  number: string;
  source: MfgDemandSource;
  orderId: string | null;
  orderNumber: string | null;
  orderLineId: string | null;
  variantId: string;
  sku: string;
  variantTitle: string;
  productId: string;
  productName: string;
  quantity: number;
  /** Planned on manufacturing orders still running (not cancelled or completed). */
  allocatedQty: number;
  fulfilledQty: number;
  dueDate: string | null;
  priority: MfgPriority;
  status: MfgDemandStatus;
  notes: string | null;
  createdAt: string;
}

/** One variant on the planning board. */
export interface PlanningRow {
  variantId: string;
  sku: string;
  variantTitle: string;
  productId: string;
  productName: string;
  openDemand: number;
  allocated: number;
  /** Finished stock on hand, less reserved, at the locations the person can see. */
  availableStock: number;
  toMake: number;
  earliestDue: string | null;
  demandCount: number;
  /** Whether the product can be released today (active BOM and routing). */
  ready: boolean;
}
