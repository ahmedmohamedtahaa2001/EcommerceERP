import type { JobStatus, MfgDepartment, MfgExecutionType, MfgPriority, MfgUnit, MoStatus } from "@saturn/domain";

import type { Bom, Routing } from "../engineering/types";

export interface MoSummary {
  id: string;
  number: string;
  productId: string;
  productName: string;
  status: MoStatus;
  priority: MfgPriority;
  plannedQty: number;
  finishedQty: number;
  plannedStart: string | null;
  plannedFinish: string | null;
  jobsTotal: number;
  jobsDone: number;
  /** Planned finish is in the past and the MO isn't done. */
  late: boolean;
  /** Why the order is on hold (only while it is). */
  holdReason: string | null;
  heldAt: string | null;
  createdAt: string;
}

export interface MoAllocation {
  id: string;
  demandId: string;
  demandNumber: string;
  orderNumber: string | null;
  quantity: number;
  fulfilledQty: number;
}

export interface MoLine {
  id: string;
  variantId: string;
  sku: string;
  variantTitle: string;
  plannedQty: number;
  finishedQty: number;
  allocations: MoAllocation[];
}

export interface Job {
  id: string;
  moId: string;
  stepKey: string;
  name: string;
  operationId: string | null;
  workCenterId: string | null;
  /** The line this step runs on (Phase 3b). */
  lineId: string | null;
  department: MfgDepartment;
  executionType: MfgExecutionType;
  standardMinutes: number;
  qcGate: boolean;
  optional: boolean;
  status: JobStatus;
  receivedQty: number;
  goodQty: number;
  reworkQty: number;
  scrapQty: number;
  holdQty: number;
  /** Pieces received and not yet accounted for. */
  availableQty: number;
  openRuns: number;
  predecessors: string[];
  startedAt: string | null;
  completedAt: string | null;
}

export interface JobRun {
  id: string;
  jobId: string;
  stepKey: string;
  status: "open" | "closed";
  startedAt: string;
  endedAt: string | null;
  operatorId: string | null;
  operatorName: string | null;
  workstation: string | null;
  goodQty: number;
  reworkQty: number;
  scrapQty: number;
  holdQty: number;
  notes: string | null;
  /** The line the step ran on, and who did the work. */
  lineName: string | null;
  workerNames: string[];
}

export interface MaterialRequirement {
  materialId: string;
  code: string;
  name: string;
  unit: MfgUnit;
  /** Needed for the order, waste included (material unit). */
  quantity: number;
  standardCostMinor: number;
  /** Issued to the order so far, less what came back (material unit). */
  issued: number;
  returned: number;
  /** Still to issue: needed less net issued, never negative. */
  outstanding: number;
  /** Available now across store locations (0 when the reader can't see stock). */
  available: number;
  /** Kept as individual rolls (fabric). */
  tracksRolls: boolean;
}

export interface MoDetail extends MoSummary {
  notes: string | null;
  bomVersion: number | null;
  routingVersion: number | null;
  releasedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  lines: MoLine[];
  jobs: Job[];
  runs: JobRun[];
  materials: MaterialRequirement[];
  /** Good output of the last step(s): what completion must account for. */
  output: number;
}

export interface MoSnapshot {
  bom: Bom;
  routing: Routing;
}

/** A job on the shop floor queue. */
export interface FloorJob extends Job {
  moNumber: string;
  productName: string;
  priority: MfgPriority;
  plannedFinish: string | null;
  /** The caller's own open run on this job, if any. */
  myOpenRunId: string | null;
}

export interface FactoryOverview {
  activeOrders: number;
  draftOrders: number;
  lateOrders: number;
  piecesInProduction: number;
  goodToday: number;
  scrapToday: number;
  finishedToday: number;
  openDemand: number;
  departments: { department: MfgDepartment; ready: number; inProgress: number; waiting: number }[];
}
