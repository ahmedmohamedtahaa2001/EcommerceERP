import { apiFetch, downloadFile } from "./client";

export const SLA_STAGES = ["confirm", "start_pick", "picking", "label", "pack", "handover", "deliver"] as const;
export type SlaStage = (typeof SLA_STAGES)[number];
type L = { ar: string; en: string };

export interface LiveOrder {
  orderId: string;
  orderNumber: string;
  status: string;
  channel: string;
  stage: SlaStage;
  stageSince: string;
  stepAgeHours: number;
  totalAgeHours: number;
  items: number;
  risk: string | null;
  limitHours: number | null;
  breached: boolean;
}
export interface BottleneckCard {
  stage: SlaStage;
  count: number;
  breached: number;
  oldestOrderNumber: string | null;
  oldestHours: number | null;
  avgHours: number | null;
  waitingFor: L;
  action: L;
}
export interface SlaConfig {
  hours: Record<SlaStage, number>;
  channels: Record<string, Partial<Record<SlaStage, number>>>;
}
const qs = (r: { from?: string; to?: string }) => new URLSearchParams(r as Record<string, string>).toString();

export const getLive = () => apiFetch<{ orders: LiveOrder[] }>("/v1/fulfillment/live");
export const getBottlenecks = () =>
  apiFetch<{ cards: BottleneckCard[]; issues: { count: number; oldestHours: number | null; avgHours: number | null } }>(
    "/v1/fulfillment/bottlenecks",
  );
export const downloadBreaches = (lang: "ar" | "en") => downloadFile(`/v1/fulfillment/breaches?format=csv&lang=${lang}`);
export const getTimings = (r: { from: string; to: string }) =>
  apiFetch<{ stages: { key: string; orders: number; avgHours: number | null; p50Hours: number | null; p90Hours: number | null }[]; reopenedOrders: number }>(
    `/v1/fulfillment/timings?${qs(r)}`,
  );
export const getTransitions = (r: { from: string; to: string }) =>
  apiFetch<{ transitions: { id: string; orderNumber: string; from: string | null; to: string; by: string; role: string | null; source: string; at: string; dwellSeconds: number | null }[] }>(
    `/v1/fulfillment/transitions?${qs(r)}`,
  );
export const downloadTransitions = (r: { from: string; to: string }) => downloadFile(`/v1/fulfillment/transitions?format=csv&${qs(r)}`);
export const getTeam = (r: { from: string; to: string }) =>
  apiFetch<{
    formula: L;
    pickers: { workerId: string; name: string; orders: number; units: number; scans: number; packErrors: number; missingUnits: number; score: number }[];
    packers: { workerId: string; name: string; packed: number; medianPackMinutes: number | null }[];
  }>(`/v1/fulfillment/team?${qs(r)}`);
export const getSla = () => apiFetch<SlaConfig>("/v1/fulfillment/sla");
export const saveSla = (s: SlaConfig) => apiFetch<SlaConfig>("/v1/fulfillment/sla", { method: "PUT", body: s });

export interface BoardCard {
  orderId: string;
  orderNumber: string;
  status: string;
  channel: string;
  totalMinor: number;
  createdAt: string;
  customerName: string | null;
  phone: string;
  problem: string | null;
}
export const getBoard = (channel?: string) =>
  apiFetch<{ lanes: { lane: string; total: number; cards: BoardCard[] }[] }>(
    `/v1/orders/board${channel ? `?channel=${encodeURIComponent(channel)}` : ""}`,
  );
