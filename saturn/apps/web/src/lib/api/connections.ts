import { apiFetch } from "./client";

/** Wire shapes of apps/api/src/connections (the credentials center). */
export interface ProviderField {
  key: string;
  label: { ar: string; en: string };
  secret: boolean;
  required: boolean;
  kind?: "text" | "url" | "number" | "email" | "select" | "boolean";
  options?: string[];
  placeholder?: string;
  help?: { ar: string; en: string };
  generate?: boolean;
  default?: string;
  /** Shorter values are refused. */
  minLength?: number;
}
export interface Provider {
  id: string;
  category: "messaging" | "email" | "payments" | "stores" | "ai" | "custom";
  name: { ar: string; en: string };
  description: { ar: string; en: string };
  docsUrl?: string;
  fields: ProviderField[];
  webhook?: boolean;
  testable: boolean;
}
export interface Connection {
  id: string;
  provider: string;
  label: string;
  config: Record<string, string>;
  secrets: Record<string, { set: boolean; hint: string | null }>;
  active: boolean;
  status: "untested" | "ok" | "failed" | "saved";
  lastTestedAt: string | null;
  lastError: string | null;
  webhookPath: string | null;
}

export const listProviders = () =>
  apiFetch<{ vaultConfigured: boolean; providers: Provider[] }>("/v1/connections/providers");
export const listConnections = () =>
  apiFetch<{ vaultConfigured: boolean; connections: Connection[] }>("/v1/connections");
export const createConnection = (input: { provider: string; label?: string; values: Record<string, string> }) =>
  apiFetch<Connection>("/v1/connections", { method: "POST", body: input });
export const updateConnection = (
  id: string,
  input: { label?: string; values?: Record<string, string>; active?: boolean },
) => apiFetch<Connection>(`/v1/connections/${encodeURIComponent(id)}`, { method: "PATCH", body: input });
export const deleteConnection = (id: string) =>
  apiFetch<null>(`/v1/connections/${encodeURIComponent(id)}`, { method: "DELETE" });
export const testConnection = (id: string) =>
  apiFetch<{ ok: boolean; detail: string; status: Connection["status"] }>(
    `/v1/connections/${encodeURIComponent(id)}/test`,
    { method: "POST", body: {} },
  );

export interface ChannelImport {
  id: string;
  provider: string;
  externalId: string;
  externalNumber: string | null;
  status: "pending" | "imported" | "failed";
  orderId: string | null;
  errorCode: string | null;
  errorDetail: string | null;
  attempts: number;
  createdAt: string;
}
export const listChannelImports = () => apiFetch<{ imports: ChannelImport[] }>("/v1/channel-imports");
export const retryChannelImport = (id: string) =>
  apiFetch<ChannelImport>(`/v1/channel-imports/${encodeURIComponent(id)}/retry`, { method: "POST", body: {} });

export type TemplateState = "ready" | "not_checked" | "old" | "missing" | "other_language" | "not_approved" | "wrong_values" | "needs_more";
export interface TemplateOverview {
  connected: boolean;
  /** Meta soon ends, or has ended, the version of its interface SATURN uses. */
  apiNotice?: "ending" | "ended" | null;
  hasAccount: boolean;
  language: string;
  checkedAt: string | null;
  templates: { name: string; language: string; status: string; category: string | null; body: string | null; values: number; needsMore: boolean }[];
  uses: { place: string; name: string; values: number; on: boolean | null; state: TemplateState; status: string | null }[];
}
export const getTemplates = () => apiFetch<TemplateOverview>("/v1/message-templates");
export const checkTemplates = () => apiFetch<TemplateOverview>("/v1/message-templates/check", { method: "POST", body: {} });
