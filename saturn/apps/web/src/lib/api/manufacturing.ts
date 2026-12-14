import { apiFetch } from "./client";

/** The factory (docs/plans/2026-12-14-manufacturing.md). Mirrors apps/api/src/contexts/manufacturing. */

export const DEPARTMENTS = ["cutting", "sewing", "washing", "printing", "embroidery", "finishing", "packing", "other"] as const;
export type Department = (typeof DEPARTMENTS)[number];
export type ExecutionType = "in_house" | "outsourced";
export const MATERIAL_CATEGORIES = ["fabric", "trim", "thread", "label", "packaging", "chemical", "other"] as const;
export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];
export const UNITS = ["m", "cm", "kg", "g", "piece", "cone", "roll", "liter"] as const;
export type Unit = (typeof UNITS)[number];
export type VersionStatus = "draft" | "active" | "archived";
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export type MoStatus = "draft" | "released" | "in_progress" | "on_hold" | "completed" | "cancelled";
export type JobStatus = "waiting" | "ready" | "in_progress" | "paused" | "completed" | "skipped" | "cancelled";

export interface WorkCenter {
  id: string;
  code: string;
  name: string;
  department: Department;
  capacityMinutesPerDay: number;
  hourlyRateMinor: number;
  active: boolean;
}
export type WorkCenterInput = Omit<WorkCenter, "id">;

export interface Operation {
  id: string;
  code: string;
  name: string;
  department: Department;
  defaultWorkCenterId: string | null;
  standardMinutes: number;
  executionType: ExecutionType;
  qcRequired: boolean;
  instructions: string | null;
  active: boolean;
}
export type OperationInput = Omit<Operation, "id">;

export interface Material {
  id: string;
  code: string;
  name: string;
  category: MaterialCategory;
  unit: Unit;
  standardCostMinor: number;
  notes: string | null;
  active: boolean;
  /** Kept as individual rolls (fabric). */
  tracksRolls: boolean;
  /** The inventory item's SKU, MAT-<CODE>. */
  sku: string | null;
  variantId: string | null;
  /** In the material's unit, across the locations the reader can see. */
  onHand: number;
  available: number;
}
export type MaterialInput = Omit<Material, "id" | "sku" | "variantId" | "onHand" | "available">;

export type RollStatus = "available" | "quarantined" | "finished";

export interface FabricRoll {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: Unit;
  rollCode: string;
  supplierRef: string | null;
  lot: string | null;
  dyeLot: string | null;
  shade: string | null;
  widthCm: number | null;
  gsm: number | null;
  grade: string | null;
  locationId: string;
  locationName: string | null;
  receivedQty: number;
  balance: number;
  status: RollStatus;
  notes: string | null;
  createdAt: string;
}

export interface MaterialIssue {
  id: string;
  moId: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: Unit;
  rollId: string | null;
  rollCode: string | null;
  locationId: string;
  locationName: string | null;
  kind: "issue" | "return";
  quantity: number;
  notes: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface StoreLocation {
  id: string;
  name: string;
  code: string | null;
  type: string;
}

export interface RollDetails {
  rollCode: string;
  supplierRef: string | null;
  lot: string | null;
  dyeLot: string | null;
  shade: string | null;
  widthCm: number | null;
  gsm: number | null;
  grade: string | null;
}

export interface EngineeringProduct {
  id: string;
  name: string;
  status: string;
  variantCount: number;
  activeBomVersion: number | null;
  activeRoutingVersion: number | null;
}

export interface BomLine {
  id: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: Unit;
  standardCostMinor: number;
  quantityPerPiece: string;
  wastePercent: string;
  variantId: string | null;
  notes: string | null;
}
export interface Bom {
  id: string;
  productId: string;
  version: number;
  status: VersionStatus;
  notes: string | null;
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
  department: Department;
  executionType: ExecutionType;
  standardMinutes: number;
  qcGate: boolean;
  optional: boolean;
}
export interface Routing {
  id: string;
  productId: string;
  version: number;
  status: VersionStatus;
  notes: string | null;
  approvedAt: string | null;
  createdAt: string;
  steps: RoutingStep[];
  links: { from: string; to: string }[];
}
export interface ProductEngineering {
  product: { id: string; name: string; status: string };
  variants: { id: string; sku: string; title: string }[];
  boms: Bom[];
  routings: Routing[];
}

export interface Demand {
  id: string;
  number: string;
  source: "sales_order" | "replenishment" | "manual";
  orderId: string | null;
  orderNumber: string | null;
  variantId: string;
  sku: string;
  variantTitle: string;
  productId: string;
  productName: string;
  quantity: number;
  allocatedQty: number;
  fulfilledQty: number;
  dueDate: string | null;
  priority: Priority;
  status: "open" | "fulfilled" | "cancelled";
  notes: string | null;
  createdAt: string;
}

export interface PlanningRow {
  variantId: string;
  sku: string;
  variantTitle: string;
  productId: string;
  productName: string;
  openDemand: number;
  allocated: number;
  availableStock: number;
  toMake: number;
  earliestDue: string | null;
  demandCount: number;
  ready: boolean;
}

export interface MoSummary {
  id: string;
  number: string;
  productId: string;
  productName: string;
  status: MoStatus;
  priority: Priority;
  plannedQty: number;
  finishedQty: number;
  plannedStart: string | null;
  plannedFinish: string | null;
  jobsTotal: number;
  jobsDone: number;
  late: boolean;
  holdReason: string | null;
  heldAt: string | null;
  createdAt: string;
}

export interface Job {
  id: string;
  moId: string;
  stepKey: string;
  name: string;
  operationId?: string | null;
  /** The line this step runs on. */
  lineId?: string | null;
  department: Department;
  executionType: ExecutionType;
  standardMinutes: number;
  qcGate: boolean;
  optional: boolean;
  status: JobStatus;
  receivedQty: number;
  goodQty: number;
  reworkQty: number;
  scrapQty: number;
  holdQty: number;
  availableQty: number;
  openRuns: number;
  predecessors: string[];
}

export interface JobRun {
  id: string;
  jobId: string;
  stepKey: string;
  status: "open" | "closed";
  startedAt: string;
  endedAt: string | null;
  operatorName: string | null;
  workstation: string | null;
  goodQty: number;
  reworkQty: number;
  scrapQty: number;
  holdQty: number;
  notes: string | null;
  lineName?: string | null;
  workerNames?: string[];
}

export interface MoDetail extends MoSummary {
  notes: string | null;
  bomVersion: number | null;
  routingVersion: number | null;
  releasedAt: string | null;
  completedAt: string | null;
  lines: {
    id: string;
    variantId: string;
    sku: string;
    variantTitle: string;
    plannedQty: number;
    finishedQty: number;
    allocations: { id: string; demandNumber: string; orderNumber: string | null; quantity: number; fulfilledQty: number }[];
  }[];
  jobs: Job[];
  runs: JobRun[];
  materials: {
    materialId: string;
    code: string;
    name: string;
    unit: Unit;
    quantity: number;
    standardCostMinor: number;
    issued: number;
    returned: number;
    outstanding: number;
    available: number;
    tracksRolls: boolean;
  }[];
  output: number;
}

export interface FloorJob extends Job {
  moNumber: string;
  productName: string;
  priority: Priority;
  plannedFinish: string | null;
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
  departments: { department: Department; ready: number; inProgress: number; waiting: number }[];
}

export interface RunCounts {
  good: number;
  rework: number;
  scrap: number;
  hold: number;
  notes?: string | null;
  /** Who did the work; a team shares the good pieces. */
  workerIds?: string[];
}

const base = "/v1/manufacturing";
const post = <T>(path: string, body: unknown = {}) => apiFetch<T>(`${base}${path}`, { method: "POST", body });
const put = <T>(path: string, body: unknown) => apiFetch<T>(`${base}${path}`, { method: "PUT", body });
const patch = <T>(path: string, body: unknown) => apiFetch<T>(`${base}${path}`, { method: "PATCH", body });

export const getOverview = () => apiFetch<FactoryOverview>(`${base}/overview`);

export const listWorkCenters = () => apiFetch<{ workCenters: WorkCenter[] }>(`${base}/work-centers`);
export const saveWorkCenter = (input: WorkCenterInput, id?: string) =>
  id ? put<WorkCenter>(`/work-centers/${id}`, input) : post<WorkCenter>("/work-centers", input);
export const listOperations = () => apiFetch<{ operations: Operation[] }>(`${base}/operations`);
export const saveOperation = (input: OperationInput, id?: string) =>
  id ? put<Operation>(`/operations/${id}`, input) : post<Operation>("/operations", input);
export const listMaterials = () => apiFetch<{ materials: Material[] }>(`${base}/materials`);
export const saveMaterial = (input: MaterialInput, id?: string) =>
  id ? put<Material>(`/materials/${id}`, input) : post<Material>("/materials", input);

export const listEngineeringProducts = (search: string, configured = false) =>
  apiFetch<{ products: EngineeringProduct[] }>(
    `${base}/products?search=${encodeURIComponent(search)}${configured ? "&configured=true" : ""}`,
  );
export const getProductEngineering = (productId: string) => apiFetch<ProductEngineering>(`${base}/products/${productId}`);
export const newBomVersion = (productId: string, copyFromId?: string) =>
  post<Bom>("/boms", { productId, ...(copyFromId ? { copyFromId } : {}) });
export const saveBom = (
  id: string,
  draft: { notes: string | null; lines: { materialId: string; quantityPerPiece: string; wastePercent: string; variantId: string | null; notes: string | null }[] },
) => put<Bom>(`/boms/${id}`, draft);
export const activateBom = (id: string) => post<Bom>(`/boms/${id}/activate`);
export const archiveBom = (id: string) => post<Bom>(`/boms/${id}/archive`);
export const newRoutingVersion = (productId: string, copyFromId?: string) =>
  post<Routing>("/routings", { productId, ...(copyFromId ? { copyFromId } : {}) });
export const saveRouting = (
  id: string,
  draft: {
    notes: string | null;
    steps: { key: string; name: string; operationId: string; workCenterId: string | null; qcGate: boolean; optional: boolean }[];
    links: { from: string; to: string }[];
  },
) => put<Routing>(`/routings/${id}`, draft);
export const activateRouting = (id: string) => post<Routing>(`/routings/${id}/activate`);
export const archiveRouting = (id: string) => post<Routing>(`/routings/${id}/archive`);

export const listDemands = (status = "open") => apiFetch<{ demands: Demand[] }>(`${base}/demands?status=${status}`);
export const createDemand = (input: { variantId: string; quantity: number; dueDate: string | null; priority: Priority; notes: string | null }) =>
  post<Demand>("/demands", { source: "replenishment", ...input });
export const createDemandFromOrder = (input: { orderNumber: string; dueDate: string | null; priority: Priority }) =>
  post<{ demands: Demand[] }>("/demands/from-order", input);
export const cancelDemand = (id: string) => post<Demand>(`/demands/${id}/cancel`);
export const getPlanningBoard = () => apiFetch<{ rows: PlanningRow[] }>(`${base}/planning`);

export const listManufacturingOrders = (status?: string, cursor?: string | null) =>
  apiFetch<{ orders: MoSummary[]; nextCursor: string | null }>(`${base}/orders`, {
    searchParams: { limit: 100, status, cursor: cursor ?? undefined },
  });
export const getManufacturingOrder = (id: string) => apiFetch<MoDetail>(`${base}/orders/${id}`);
export const createManufacturingOrder = (input: {
  productId: string;
  priority: Priority;
  plannedStart: string | null;
  plannedFinish: string | null;
  notes: string | null;
  lines: { variantId: string; plannedQty: number }[];
}) => post<MoDetail>("/orders", input);
export const releaseManufacturingOrder = (id: string) => post<MoDetail>(`/orders/${id}/release`);
export const holdManufacturingOrder = (id: string, reason: string) => post<MoDetail>(`/orders/${id}/hold`, { reason });
export const resumeManufacturingOrder = (id: string) => post<MoDetail>(`/orders/${id}/resume`);
export const cancelManufacturingOrder = (id: string) => post<MoDetail>(`/orders/${id}/cancel`);
export const completeManufacturingOrder = (id: string, finished: Record<string, number>) =>
  post<MoDetail>(`/orders/${id}/complete`, { finished });

export const listFloorJobs = (department?: string) =>
  apiFetch<{ jobs: FloorJob[] }>(`${base}/jobs${department ? `?department=${department}` : ""}`);
/**
 * `requestKey`: made once per form (not per click), so a double tap or a
 * retry after a dropped connection records the work once.
 */
export const startRun = (jobId: string, workstation: string | null, requestKey: string) =>
  post<JobRun>(`/jobs/${jobId}/runs/start`, { workstation, idempotencyKey: requestKey });
export const finishRun = (runId: string, counts: RunCounts) => post<JobRun>(`/runs/${runId}/finish`, counts);
export const recordRun = (jobId: string, counts: RunCounts & { workstation?: string | null }, requestKey: string) =>
  post<JobRun>(`/jobs/${jobId}/runs`, { ...counts, idempotencyKey: requestKey });
export const settleJob = (jobId: string, input: { from: "rework" | "hold"; toGood: number; toScrap: number; reason: string | null }) =>
  post<Job>(`/jobs/${jobId}/settle`, input);
export const skipJob = (jobId: string) => post<Job>(`/jobs/${jobId}/skip`, {});

// ---- Materials store ---------------------------------------------------------------

export const listStoreLocations = () => apiFetch<{ locations: StoreLocation[] }>(`${base}/store-locations`);
export const getMaterialStock = (materialId: string) =>
  apiFetch<{ locations: { locationId: string; locationName: string; onHand: number; available: number }[]; rolls: FabricRoll[] }>(
    `${base}/materials/${materialId}/stock`,
  );
export const receiveMaterial = (
  materialId: string,
  input: { locationId: string; quantity: string; roll?: RollDetails; notes: string | null },
  requestKey: string,
) => post<{ replayed: boolean; roll: FabricRoll | null }>(`/materials/${materialId}/receipts`, { ...input, idempotencyKey: requestKey });
export const listRolls = (filter: { materialId?: string; status?: string; search?: string }) => {
  const q = new URLSearchParams();
  if (filter.materialId) q.set("materialId", filter.materialId);
  if (filter.status) q.set("status", filter.status);
  if (filter.search) q.set("search", filter.search);
  return apiFetch<{ rolls: FabricRoll[] }>(`${base}/rolls?${q.toString()}`);
};
export const updateRoll = (rollId: string, input: { status?: "available" | "quarantined"; measuredQuantity?: string; reason?: string }) =>
  patch<FabricRoll>(`/rolls/${rollId}`, input);
export const listMaterialIssues = (moId: string) => apiFetch<{ issues: MaterialIssue[] }>(`${base}/orders/${moId}/material-issues`);
export const moveMaterial = (
  moId: string,
  input: { materialId: string; locationId: string; kind: "issue" | "return"; quantity: string; rollId?: string; notes: string | null },
  requestKey: string,
) => post<MaterialIssue>(`/orders/${moId}/material-issues`, { ...input, idempotencyKey: requestKey });

// ---- Cutting -----------------------------------------------------------------------

export interface MarkerRatio {
  variantId: string;
  pieces: number;
  title: string;
}

/** A cutting layout of a product on a fabric; lengths in the fabric's unit. */
export interface Marker {
  id: string;
  code: string;
  name: string;
  productId: string;
  productName: string;
  materialId: string;
  materialCode: string;
  materialName: string;
  unit: Unit;
  plyLength: number;
  widthCm: number | null;
  efficiencyPct: number | null;
  ratios: MarkerRatio[];
  piecesPerPly: number;
  notes: string | null;
  active: boolean;
}

export interface MarkerInput {
  code: string;
  name: string;
  productId: string;
  materialId: string;
  plyLength: string;
  widthCm: number | null;
  efficiencyPct: number | null;
  ratios: { variantId: string; pieces: number }[];
  notes: string | null;
  active: boolean;
}

export type LayStatus = "planned" | "cut" | "cancelled";

export interface LayRoll {
  rollId: string;
  rollCode: string;
  dyeLot: string | null;
  shade: string | null;
  plies: number;
  used: number;
  endBit: number;
  remnant: number;
  remnantRollCode: string | null;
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
  unit: Unit;
  plyLength: number;
  ratios: MarkerRatio[];
  plannedPlies: number;
  bundleSize: number;
  status: LayStatus;
  cutPlies: number | null;
  pieces: number | null;
  plannedFabric: number;
  usedFabric: number | null;
  endBits: number | null;
  rolls: LayRoll[];
  bundleCount: number;
  notes: string | null;
  cutAt: string | null;
  createdAt: string;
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

export interface HeldRoll {
  rollId: string;
  rollCode: string;
  materialId: string;
  dyeLot: string | null;
  shade: string | null;
  widthCm: number | null;
  held: number;
}

export interface CutRollInput {
  rollId: string;
  plies: number;
  endBit: string;
  remnant: string;
}

export const listMarkers = (productId?: string) =>
  apiFetch<{ markers: Marker[] }>(`${base}/markers${productId ? `?productId=${productId}` : ""}`);
export const saveMarker = (input: MarkerInput, id?: string) =>
  id ? put<Marker>(`/markers/${id}`, input) : post<Marker>("/markers", input);
export const listLays = (filter: { moId?: string; status?: LayStatus }) => {
  const q = new URLSearchParams();
  if (filter.moId) q.set("moId", filter.moId);
  if (filter.status) q.set("status", filter.status);
  return apiFetch<{ lays: Lay[] }>(`${base}/lays?${q.toString()}`);
};
export const getLay = (id: string) => apiFetch<{ lay: Lay; bundles: Bundle[] }>(`${base}/lays/${id}`);
export const listHeldRolls = (moId: string, materialId?: string) =>
  apiFetch<{ rolls: HeldRoll[] }>(`${base}/orders/${moId}/held-rolls${materialId ? `?materialId=${materialId}` : ""}`);
export const listOrderBundles = (moId: string) => apiFetch<{ bundles: Bundle[] }>(`${base}/orders/${moId}/bundles`);
export const planLay = (moId: string, input: { markerId: string; plannedPlies: number; bundleSize: number; notes: string | null }) =>
  post<Lay>(`/orders/${moId}/lays`, input);
export const cancelLay = (id: string) => post<Lay>(`/lays/${id}/cancel`);
export const cutLay = (id: string, input: { rolls: CutRollInput[]; bundleSize?: number }) =>
  post<{ lay: Lay; bundles: Bundle[] }>(`/lays/${id}/cut`, input);

// ---- Floor: bundles through the steps ----------------------------------------------

export type BundleStatus = "cut" | "in_progress" | "rework" | "hold" | "split" | "done" | "scrapped" | "cancelled";

export interface FloorBundle {
  id: string;
  code: string;
  moId: string;
  moNumber: string;
  productName: string;
  variantId: string;
  sku: string;
  variantTitle: string;
  pieces: number;
  quantity: number;
  status: BundleStatus;
  origin: "cut" | "rework" | "hold";
  parentCode: string | null;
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
  department: string;
  jobStatus: string;
  operationId?: string | null;
  lineId?: string | null;
  passed: boolean;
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

export interface BundleView {
  bundle: FloorBundle;
  order: { id: string; number: string; status: MoStatus; holdReason: string | null };
  steps: BundleStep[];
  children: { code: string; pieces: number; status: BundleStatus }[];
  history: BundleEvent[];
}

export interface BoardStep {
  jobId: string;
  stepKey: string;
  name: string;
  department: string;
  jobStatus: string;
  waiting: FloorBundle[];
  here: FloorBundle[];
  parked: FloorBundle[];
  doneBundles: number;
  donePieces: number;
}

export const findBundle = (code: string) => apiFetch<BundleView>(`${base}/bundles/by-code/${encodeURIComponent(code.trim())}`);
export const getWipBoard = (moId: string) => apiFetch<{ steps: BoardStep[] }>(`${base}/orders/${moId}/wip`);
/** `requestKey`: made once per action shown, so a double tap or retry records once. */
export const receiveBundle = (id: string, jobId: string, requestKey: string) =>
  post<BundleView>(`/bundles/${id}/receive`, { jobId, idempotencyKey: requestKey });
export const recordBundle = (
  id: string,
  input: {
    jobId: string;
    good: number;
    rework: number;
    scrap: number;
    hold: number;
    workstation: string | null;
    notes: string | null;
    workerIds?: string[];
  },
  requestKey: string,
) => post<BundleView>(`/bundles/${id}/record`, { ...input, idempotencyKey: requestKey });
export const settleBundle = (id: string, input: { toGood: number; toScrap: number; reason: string | null }) =>
  post<BundleView>(`/bundles/${id}/settle`, input);

// ---- People, lines, shifts, downtime (Phase 3b) ----------------------------------

export const SKILL_LEVELS = ["learning", "able", "skilled", "trainer"] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];
export const DOWNTIME_REASONS = ["machine", "material", "power", "quality", "no_operator", "changeover", "waiting_work", "other"] as const;
export type DowntimeReason = (typeof DOWNTIME_REASONS)[number];

export interface Line {
  id: string;
  code: string;
  name: string;
  department: Department;
  workCenterId: string | null;
  active: boolean;
  workerCount: number;
}

export interface Worker {
  id: string;
  code: string;
  name: string;
  department: Department | null;
  lineId: string | null;
  lineName: string | null;
  userId: string | null;
  active: boolean;
  skills: { operationId: string; level: SkillLevel }[];
}

export interface Shift {
  id: string;
  code: string;
  name: string;
  startsAt: string;
  endsAt: string;
  active: boolean;
}

export interface Downtime {
  id: string;
  lineId: string | null;
  lineName: string | null;
  workCenterId: string | null;
  jobId: string | null;
  reason: DowntimeReason;
  notes: string | null;
  startedAt: string;
  endedAt: string | null;
  minutes: number;
  createdByName: string | null;
}

export interface Handover {
  id: string;
  day: string;
  shiftId: string | null;
  shiftName: string | null;
  lineId: string | null;
  lineName: string | null;
  notes: string;
  openIssues: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface LineDay {
  line: Line;
  target: number | null;
  good: number;
  rework: number;
  scrap: number;
  runs: number;
  downtimeMinutes: number;
  openDowntime: Downtime | null;
  activeWorkers: number;
}

export interface LineBoard {
  day: string;
  currentShift: Shift | null;
  lines: LineDay[];
  downtime: Downtime[];
  handovers: Handover[];
}

export interface WorkerOutput {
  workerId: string;
  code: string;
  name: string;
  lineName: string | null;
  runs: number;
  good: number;
  alone: number;
}

type LineInput = { code: string; name: string; department: Department; workCenterId: string | null; active: boolean };
type WorkerInput = { code: string; name: string; department: Department | null; lineId: string | null; userId: string | null; active: boolean };
type ShiftInput = { code: string; name: string; startsAt: string; endsAt: string; active: boolean };

export const listLines = () => apiFetch<{ items: Line[] }>(`${base}/lines`);
export const saveLine = (input: LineInput, id?: string) => (id ? put<Line>(`/lines/${id}`, input) : post<Line>("/lines", input));
export const setLineTarget = (lineId: string, day: string, targetPieces: number) =>
  put<{ lineId: string; day: string; targetPieces: number }>(`/lines/${lineId}/target`, { day, targetPieces });
export const setJobLine = (jobId: string, lineId: string | null) => put<{ jobId: string; lineId: string | null }>(`/jobs/${jobId}/line`, { lineId });

export const listWorkers = () => apiFetch<{ items: Worker[] }>(`${base}/workers`);
export const saveWorker = (input: WorkerInput, id?: string) => (id ? put<Worker>(`/workers/${id}`, input) : post<Worker>("/workers", input));
export const setWorkerSkills = (id: string, skills: { operationId: string; level: SkillLevel }[]) => put<Worker>(`/workers/${id}/skills`, { skills });
export const getWorkerOutput = (from: string, to: string) =>
  apiFetch<{ items: WorkerOutput[] }>(`${base}/workers/output?from=${from}&to=${to}`);

export const listShifts = () => apiFetch<{ items: Shift[] }>(`${base}/shifts`);
export const saveShift = (input: ShiftInput, id?: string) => (id ? put<Shift>(`/shifts/${id}`, input) : post<Shift>("/shifts", input));

export const getLineBoard = (day?: string) => apiFetch<LineBoard>(`${base}/line-board${day ? `?day=${day}` : ""}`);
export const startDowntime = (input: { lineId: string | null; workCenterId?: string | null; reason: DowntimeReason; notes: string | null }) =>
  post<Downtime>("/downtime", input);
export const endDowntime = (id: string) => post<Downtime>(`/downtime/${id}/end`, {});
export const addHandover = (input: { day: string; shiftId: string | null; lineId: string | null; notes: string; openIssues: string | null }) =>
  post<Handover>("/handovers", input);
