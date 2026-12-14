import type { JobStatus, MfgDepartment, MoStatus } from "@saturn/domain";

export type BundleStatus = "cut" | "in_progress" | "rework" | "hold" | "split" | "done" | "scrapped" | "cancelled";

/** A bundle as the floor sees it. */
export interface FloorBundle {
  id: string;
  code: string;
  moId: string;
  moNumber: string;
  productName: string;
  variantId: string;
  sku: string;
  variantTitle: string;
  /** Pieces in it now; `quantity` is what it started with. */
  pieces: number;
  quantity: number;
  status: BundleStatus;
  origin: "cut" | "rework" | "hold";
  parentCode: string | null;
  /** For a rework/hold bundle: the step where it waits to be decided. */
  originJobId: string | null;
  rollCode: string | null;
  dyeLot: string | null;
  shade: string | null;
  holderJobId: string | null;
  receivedAt: string | null;
  receivedByName: string | null;
}

export interface BundleStep {
  jobId: string;
  stepKey: string;
  name: string;
  department: MfgDepartment;
  jobStatus: JobStatus;
  operationId: string | null;
  lineId: string | null;
  /** The bundle has been through this step. */
  passed: boolean;
  /** The bundle can be worked here now. */
  next: boolean;
}

export interface BundleEvent {
  id: string;
  kind: "received" | "recorded" | "split" | "settled";
  jobId: string;
  stepName: string;
  good: number;
  rework: number;
  scrap: number;
  hold: number;
  childCode: string | null;
  notes: string | null;
  byName: string | null;
  createdAt: string;
}

/** Everything the scan screen shows for one bundle. */
export interface BundleView {
  bundle: FloorBundle;
  order: { id: string; number: string; status: MoStatus; holdReason: string | null };
  steps: BundleStep[];
  children: { code: string; pieces: number; status: BundleStatus }[];
  history: BundleEvent[];
}

/** One step's column on the WIP board. */
export interface BoardStep {
  jobId: string;
  stepKey: string;
  name: string;
  department: MfgDepartment;
  jobStatus: JobStatus;
  /** Can come here next, not taken in yet. */
  waiting: FloorBundle[];
  /** Taken in here, not recorded yet. */
  here: FloorBundle[];
  /** Rework or held bundles waiting for a decision at this step. */
  parked: FloorBundle[];
  /** Bundles recorded here, and their pieces. */
  doneBundles: number;
  donePieces: number;
}
