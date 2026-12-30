import { apiFetch } from "./client";

export type AlertSeverity = "info" | "warning" | "critical";

export interface TeamAlert {
  id: string;
  kind: string;
  severity: AlertSeverity;
  message: string;
  source: string;
  dedupeKey: string | null;
  triggeredAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  params: Record<string, number> | null;
}

export interface AlertCheck {
  key: string;
  on: boolean;
  limit: number;
  hours?: number;
  value: number | null;
  breached: boolean;
  checkedAt: string | null;
}

export const getAlertChecks = () => apiFetch<{ checks: AlertCheck[] }>("/v1/alerts/checks");
export const saveAlertChecks = (limits: Record<string, { on: boolean; limit: number; hours?: number }>) =>
  apiFetch<{ checks: AlertCheck[] }>("/v1/alerts/checks", { method: "PUT", body: limits });

export const listAlerts = (view: "open" | "all") =>
  apiFetch<{ alerts: TeamAlert[] }>(`/v1/alerts?view=${view}`);

export const acknowledgeAlert = (id: string) =>
  apiFetch<{ alert: TeamAlert }>(`/v1/alerts/${encodeURIComponent(id)}/acknowledge`, {
    method: "POST",
    body: {},
  });
