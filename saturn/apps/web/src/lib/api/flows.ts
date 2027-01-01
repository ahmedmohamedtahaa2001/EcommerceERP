import type { FlowGraph, FlowRule, FlowStatus, RunStatus } from "@saturn/contracts";

import { apiFetch } from "./client";

export interface FlowRow {
  id: string;
  name: string;
  status: FlowStatus;
  trigger: string;
  triggerIs: string | null;
  latestVersion: number;
  liveVersion: number | null;
  publishedAt: string | null;
  publishedBy: string | null;
  updatedAt: string;
  runs: { total: number; active: number; completed: number; failed: number; cancelled: number };
  lastRunAt: string | null;
  /** Failed runs nobody has dealt with yet. */
  attention: number;
  /** The last three runs that ended all failed. */
  failing: boolean;
}
/** A live flow a person may start for one order. */
export interface StartableFlow { id: string; name: string; steps: string[]; texts: string[]; writes: boolean; ships: boolean; assigns: boolean; once: boolean }
export interface RunStats {
  days: number;
  started: number;
  completed: number;
  failed: number;
  cancelled: number;
  completedPercent: number | null;
  active: number;
  attention: number;
  overdue: number;
  startSeconds: number | null;
  reasons: { code: string; runs: number }[];
}
export interface RunFilter {
  flowId?: string | undefined;
  orderId?: string | undefined;
  view?: string | undefined;
  q?: string | undefined;
  trigger?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  reason?: string | undefined;
  before?: string | undefined;
}
export interface FlowDetail extends FlowRow {
  version: number;
  graph: FlowGraph;
  versions: { version: number; createdAt: string; createdBy: string | null; live: boolean }[];
}
export interface FlowRun {
  id: string;
  flowId: string;
  flowName: string;
  version: number;
  orderId: string;
  orderNumber: string;
  status: RunStatus;
  waitingFor: "time" | "answer" | "hours" | "retry" | null;
  resumeAt: string | null;
  nodeId: string;
  attempt: number;
  errorCode: string | null;
  errorDetail: string | null;
  startedAt: string;
  finishedAt: string | null;
  trigger: string;
  triggerIs: string | null;
  eventAt: string | null;
  /** The event on the log that started it, for newer runs. */
  eventId: string | null;
  startedBy: string | null;
  handledAt: string | null;
  handledBy: string | null;
}
export interface FlowRunStep {
  id: string;
  nodeId: string;
  kind: string;
  attempt: number;
  status: "running" | "waiting" | "done" | "failed";
  exit: string | null;
  output: Record<string, unknown>;
  errorCode: string | null;
  errorDetail: string | null;
  channel: string | null;
  delivery: string | null;
  deliveryProblem: string | null;
  startedAt: string;
  finishedAt: string | null;
}
export interface FlowRunDetail extends FlowRun {
  graph: FlowGraph;
  liveVersion: number | null;
  /** Going on can make a parcel or move a call, and this person may not. */
  needsMoreRights: boolean;
  /** The same for the version that runs now. */
  liveNeedsMoreRights: boolean;
  steps: FlowRunStep[];
}
export interface PreviewStep {
  nodeId: string;
  kind: string;
  exits: string[];
  exit: string;
  decided: boolean;
  text: string | null;
  template: { name: string; values: string[] } | null;
}
export interface Offer {
  id: string;
  name: string;
  triggerProductId: string | null;
  triggerProduct: string | null;
  /** Null with the product and SKU: it was deleted, and the offer is not sent any more. */
  variantId: string | null;
  product: string | null;
  sku: string | null;
  /** It was for orders with a product that was deleted. */
  triggerGone: boolean;
  listPriceMinor: number | null;
  priceMinor: number;
  currency: string | null;
  message: string;
  active: boolean;
  answers: { sent: number; accepted: number; rejected: number; noResponse: number; tooLate: number; notEligible: number };
}
export type OfferInput = Pick<Offer, "name" | "triggerProductId" | "priceMinor" | "message" | "active"> & { variantId: string };
export interface OfferAnswer {
  id: string;
  orderId: string;
  orderNumber: string;
  runId: string;
  priceMinor: number;
  currency: string;
  result: string;
  sentAt: string;
  answeredAt: string | null;
}
export interface TagRule {
  id: string;
  name: string;
  tagId: string;
  tag: string;
  match: "all" | "any";
  rules: FlowRule[];
  priority: number;
  enabled: boolean;
}
export interface TagRuleSettings { mode: "one" | "many"; removeUnmatched: boolean }

/** Something that happened in the business, as the log has it: ids, states and codes. */
export interface EventRow {
  id: string;
  type: string;
  producer: string | null;
  orderId: string | null;
  orderNumber: string | null;
  payload: Record<string, unknown>;
  occurredAt: string;
  state: "waiting" | "open" | "quiet" | "refused";
  quiet: string | null;
  refused: string | null;
  causedByRun: string | null;
  runs: number;
}
export interface EventDetail extends EventRow {
  flows: { flowId: string; flowName: string; run: { id: string; status: RunStatus; errorCode: string | null } | null; why: string | null }[];
  story: { events: EventRow[]; runs: { id: string; flowName: string; status: RunStatus; startedAt: string; eventId: string | null }[] };
}

const at = (id: string) => `/v1/flows/${encodeURIComponent(id)}`;
const run = (id: string) => `/v1/flow-runs/${encodeURIComponent(id)}`;

export const listFlows = () => apiFetch<{ flows: FlowRow[]; customersReachable: boolean }>("/v1/flows");
export const getFlow = (id: string, version?: number) => apiFetch<FlowDetail>(`${at(id)}${version ? `?version=${version}` : ""}`);
export const createFlow = (body: { name: string; graph: FlowGraph }) => apiFetch<FlowDetail>("/v1/flows", { method: "POST", body });
export const saveFlow = (id: string, body: { name: string; graph: FlowGraph; from: number }) => apiFetch<FlowDetail>(at(id), { method: "PUT", body });
export const changeFlow = (id: string, action: "resume" | "pause" | "archive" | "restore" | "duplicate") => apiFetch<FlowDetail>(`${at(id)}/${action}`, { method: "POST", body: {} });
/** The version on the screen: refused when someone saved a newer one meanwhile. */
export const publishFlow = (id: string, version: number) => apiFetch<FlowDetail>(`${at(id)}/publish`, { method: "POST", body: { version } });
export const stopFlowRuns = (id: string) => apiFetch<{ stopped: number }>(`${at(id)}/stop-runs`, { method: "POST", body: {} });
export const previewFlow = (body: { graph: FlowGraph; orderNumber?: string; picks: Record<string, string> }) =>
  apiFetch<{ orderNumber: string | null; steps: PreviewStep[] }>("/v1/flows/preview", { method: "POST", body });

export const listEvents = (p: { q?: string | undefined; type?: string | undefined; state?: string | undefined; before?: string | undefined }) => apiFetch<{ events: EventRow[]; next: string | null }>("/v1/events", { searchParams: { ...p } });
export const getEvent = (id: string) => apiFetch<EventDetail>(`/v1/events/${encodeURIComponent(id)}`);
export const listFlowRuns = (p: RunFilter) => apiFetch<{ runs: FlowRun[]; next: string | null }>("/v1/flow-runs", { searchParams: { ...p } });
export const flowRunStats = (days: number) => apiFetch<RunStats>("/v1/flow-runs/stats", { searchParams: { days: String(days) } });
export const handleFlowRuns = (ids: string[]) => apiFetch<{ handled: number; left: number }>("/v1/flow-runs/handled", { method: "POST", body: { ids } });
export const listStartableFlows = () => apiFetch<{ flows: StartableFlow[] }>("/v1/flows/startable");
/** `requestId` names the click: sent twice, it is still one run. */
export const startFlow = (id: string, body: { orderId: string; requestId: string }) => apiFetch<{ runId: string; repeated: boolean }>(`${at(id)}/start`, { method: "POST", body });
export const getFlowRun = (id: string) => apiFetch<FlowRunDetail>(run(id));
export const stopFlowRun = (id: string) => apiFetch<{ stopped: number }>(`${run(id)}/stop`, { method: "POST", body: {} });
export const retryFlowRun = (id: string, body: { version: "same" | "live"; mayRepeat: boolean }) => apiFetch(`${run(id)}/retry`, { method: "POST", body });

export const settleFlowRun = (id: string, outcome: "arrived" | "closed") => apiFetch(`${run(id)}/settle`, { method: "POST", body: { outcome } });

export const listOffers = () => apiFetch<{ offers: Offer[] }>("/v1/upsell-offers");
export const saveOffer = (id: string | null, body: OfferInput) =>
  apiFetch<Offer>(id ? `/v1/upsell-offers/${encodeURIComponent(id)}` : "/v1/upsell-offers", { method: id ? "PUT" : "POST", body });
export const listOfferAnswers = (id: string) => apiFetch<{ answers: OfferAnswer[] }>(`/v1/upsell-offers/${encodeURIComponent(id)}/answers`);

export const listTagRules = () => apiFetch<{ rules: TagRule[]; settings: TagRuleSettings }>("/v1/tag-rules");
export const saveTagRule = (id: string | null, body: Omit<TagRule, "id" | "tag">) =>
  apiFetch<TagRule>(id ? `/v1/tag-rules/${encodeURIComponent(id)}` : "/v1/tag-rules", { method: id ? "PUT" : "POST", body });
export const deleteTagRule = (id: string) => apiFetch(`/v1/tag-rules/${encodeURIComponent(id)}`, { method: "DELETE" });
export const saveTagRuleSettings = (body: TagRuleSettings) => apiFetch<TagRuleSettings>("/v1/tag-rules/settings", { method: "PUT", body });
export const tryTagRule = (body: { match: "all" | "any"; rules: FlowRule[] }) =>
  apiFetch<{ looked: number; matching: number; orders: string[] }>("/v1/tag-rules/try", { method: "POST", body });
