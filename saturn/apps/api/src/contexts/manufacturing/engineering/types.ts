import type {
  MfgDepartment,
  MfgExecutionType,
  MfgMaterialCategory,
  MfgUnit,
  MfgVersionStatus,
} from "@saturn/domain";

export interface WorkCenter {
  id: string;
  code: string;
  name: string;
  department: MfgDepartment;
  capacityMinutesPerDay: number;
  hourlyRateMinor: number;
  active: boolean;
  createdAt: string;
}

export interface OperationTemplate {
  id: string;
  code: string;
  name: string;
  department: MfgDepartment;
  defaultWorkCenterId: string | null;
  standardMinutes: number;
  executionType: MfgExecutionType;
  qcRequired: boolean;
  instructions: string | null;
  active: boolean;
  createdAt: string;
}

export interface Material {
  id: string;
  code: string;
  name: string;
  category: MfgMaterialCategory;
  unit: MfgUnit;
  standardCostMinor: number;
  notes: string | null;
  active: boolean;
  createdAt: string;
  /** The inventory item's SKU (MAT-<CODE>); null only before Phase 2 items existed. */
  sku: string | null;
  variantId: string | null;
  /** Kept as individual rolls (fabric). */
  tracksRolls: boolean;
  /** Stock units per material unit (m is counted in cm: 100). */
  stockFactor: number;
  /** In the material's unit, across every location the reader can see. */
  onHand: number;
  /** On hand less reserved, quarantined and damaged. */
  available: number;
}

export interface BomLine {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: MfgUnit;
  standardCostMinor: number;
  /** Exact decimal text, up to 4 places. */
  quantityPerPiece: string;
  wastePercent: string;
  variantId: string | null;
  notes: string | null;
}

export interface Bom {
  id: string;
  productId: string;
  version: number;
  status: MfgVersionStatus;
  notes: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  lines: BomLine[];
}

export interface RoutingStep {
  key: string;
  name: string;
  operationId: string;
  operationCode: string;
  workCenterId: string | null;
  workCenterCode: string | null;
  department: MfgDepartment;
  executionType: MfgExecutionType;
  standardMinutes: number;
  qcGate: boolean;
  optional: boolean;
}

export interface Routing {
  id: string;
  productId: string;
  version: number;
  status: MfgVersionStatus;
  notes: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  steps: RoutingStep[];
  links: { from: string; to: string }[];
}

export interface EngineeringProduct {
  id: string;
  name: string;
  status: string;
  variantCount: number;
  activeBomVersion: number | null;
  activeRoutingVersion: number | null;
}

export interface ProductVariant {
  id: string;
  sku: string;
  title: string;
}

export interface ProductEngineering {
  product: { id: string; name: string; status: string };
  variants: ProductVariant[];
  boms: Bom[];
  routings: Routing[];
}

/** What a manufacturing order freezes at release. */
export interface EngineeringSnapshot {
  bom: Bom;
  routing: Routing;
}

/** Who did it: a person or an API key. */
export interface Actor {
  id: string;
}
