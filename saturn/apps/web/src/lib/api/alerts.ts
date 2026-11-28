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
}

export const listAlerts = (view: "open" | "all") =>
  apiFetch<{ alerts: TeamAlert[] }>(`/v1/alerts?view=${view}`);

export const acknowledgeAlert = (id: string) =>
  apiFetch<{ alert: TeamAlert }>(`/v1/alerts/${encodeURIComponent(id)}/acknowledge`, {
    method: "POST",
    body: {},
  });
