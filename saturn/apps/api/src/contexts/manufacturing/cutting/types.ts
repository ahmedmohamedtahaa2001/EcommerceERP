import type { MarkerRatio, MfgUnit } from "@saturn/domain";

/** A cutting layout of a product on a fabric. Lengths in the fabric's unit (e.g. metres). */
export interface Marker {
  id: string;
  code: string;
  name: string;
  productId: string;
  productName: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: MfgUnit;
  plyLength: number;
  widthCm: number | null;
  efficiencyPct: number | null;
  ratios: (MarkerRatio & { title: string })[];
  /** Pieces one ply yields, all variants together. */
  piecesPerPly: number;
  notes: string | null;
  active: boolean;
}

export interface LayRoll {
  rollId: string;
  rollCode: string;
  dyeLot: string | null;
  shade: string | null;
  plies: number;
  /** In the fabric's unit. */
  used: number;
  endBit: number;
  remnant: number;
  remnantRollCode: string | null;
}

export interface Bundle {
  id: string;
  code: string;
  moId: string;
  moNumber: string;
  layId: string;
  layNumber: string;
  variantId: string;
  sku: string;
  variantTitle: string;
  productName: string;
  rollCode: string | null;
  dyeLot: string | null;
  shade: string | null;
  quantity: number;
  status: "cut" | "in_progress" | "done" | "cancelled";
  createdAt: string;
}

export interface Lay {
  id: string;
  moId: string;
  moNumber: string;
  number: string;
  markerId: string | null;
  markerCode: string | null;
  materialId: string;
  materialName: string;
  unit: MfgUnit;
  plyLength: number;
  ratios: (MarkerRatio & { title: string })[];
  plannedPlies: number;
  bundleSize: number;
  status: "planned" | "cut" | "cancelled";
  cutPlies: number | null;
  pieces: number | null;
  /** Fabric the planned plies take (fabric unit). */
  plannedFabric: number;
  /** Fabric used on the cut plies, plus end bits (fabric unit); null until cut. */
  usedFabric: number | null;
  endBits: number | null;
  rolls: LayRoll[];
  bundleCount: number;
  notes: string | null;
  cutAt: string | null;
  createdAt: string;
}

/** A roll this order holds fabric from, for the cut form. */
export interface HeldRoll {
  rollId: string;
  rollCode: string;
  materialId: string;
  dyeLot: string | null;
  shade: string | null;
  widthCm: number | null;
  /** Issued to the order, less returned, less used on cut lays (fabric unit). */
  held: number;
}
