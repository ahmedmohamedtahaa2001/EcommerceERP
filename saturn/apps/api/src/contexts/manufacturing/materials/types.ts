import type { PoolClient } from "pg";

import type { MfgUnit } from "@saturn/domain";

/** One physical fabric roll (quantities in the material's unit). */
export interface FabricRoll {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: MfgUnit;
  rollCode: string;
  supplierRef: string | null;
  lot: string | null;
  dyeLot: string | null;
  shade: string | null;
  widthCm: number | null;
  gsm: number | null;
  grade: string | null;
  locationId: string;
  /** Null when the reader can't see that location. */
  locationName: string | null;
  receivedQty: number;
  balance: number;
  status: "available" | "quarantined" | "finished";
  notes: string | null;
  createdAt: string;
}

/** Material issued to, or returned from, a manufacturing order. */
export interface MaterialIssue {
  id: string;
  moId: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: MfgUnit;
  rollId: string | null;
  rollCode: string | null;
  locationId: string;
  /** Null when the reader can't see that location. */
  locationName: string | null;
  kind: "issue" | "return";
  /** In the material's unit. */
  quantity: number;
  notes: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
}

/** A store location materials can be kept at (never a Shopify location). */
export interface MaterialLocation {
  id: string;
  name: string;
  code: string | null;
  type: string;
}

/** Stock of one material at one location (material unit). */
export interface MaterialStockAt {
  locationId: string;
  locationName: string;
  onHand: number;
  available: number;
}

/**
 * The part of the inventory context's StockService this module uses: one
 * stock movement inside the caller's transaction, so the ledger and the
 * factory rows change together. (StockService.recordInTransaction.)
 */
export interface MaterialStockLedger {
  recordInTransaction(
    client: PoolClient,
    request: {
      variantId: string;
      locationId: string;
      bucket: "on_hand" | "quarantined";
      delta: number;
      reason: string;
      reference?: string | null;
      requireAvailable?: boolean;
    },
    tenantId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<{ movement: { id: string } }>;
}
