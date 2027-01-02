import type { QueryClient } from "@tanstack/react-query";

import { apiFetch } from "./client";

/** Who carries the business's WhatsApp messages, and how each connection stands. */
export const WHATSAPP_PROVIDERS = ["whatsapp_cloud", "whatsapp_openwa"] as const;
export type WhatsAppProvider = (typeof WHATSAPP_PROVIDERS)[number];
export type LiveState = "ready" | "limited" | "connecting" | "needs_login" | "stopped" | "blocked" | "misconfigured" | "unreachable";

export interface WhatsAppCapabilities {
  templates: boolean;
  /** Buttons and lists. */
  choices: boolean;
  /** Null: no such rule. */
  freeWindowHours: number | null;
  safeRepeat: boolean;
  /** A phone is linked by scanning a code. */
  session: boolean;
  media: string[];
  maxText: number;
  maxCaption: number;
  gapMs: number;
}
export interface WhatsAppLive {
  state: LiveState;
  problems: string[];
  /** The provider's own words, mostly English. */
  detail: string | null;
  identity: string | null;
  facts: Record<string, string>;
  checkedAt: string;
  since: string;
}
export interface WhatsAppProviderStatus {
  id: WhatsAppProvider;
  /** Null: not connected. */
  connectionId: string | null;
  capabilities: WhatsAppCapabilities;
  /** Null: never checked. */
  live: WhatsAppLive | null;
}
export interface WhatsAppStatus {
  /** The owner's choice; null: automatic. */
  choice: WhatsAppProvider | null;
  active: WhatsAppProvider | null;
  providers: WhatsAppProviderStatus[];
  /** The last 7 days. */
  outbox: { waiting: number; failed: number; uncertain: number };
}

export const getWhatsAppStatus = () => apiFetch<WhatsAppStatus>("/v1/whatsapp/status");
export const chooseWhatsAppProvider = (provider: WhatsAppProvider | null) =>
  apiFetch<WhatsAppStatus>("/v1/whatsapp/provider", { method: "PUT", body: { provider } });
/** Looks at the provider now; sends nothing. */
export const checkWhatsApp = (provider: WhatsAppProvider) =>
  apiFetch<WhatsAppStatus>("/v1/whatsapp/check", { method: "POST", body: { provider } });
export const startWhatsAppSession = (provider: WhatsAppProvider) =>
  apiFetch<WhatsAppStatus>("/v1/whatsapp/session/start", { method: "POST", body: { provider } });
export const stopWhatsAppSession = (provider: WhatsAppProvider) =>
  apiFetch<WhatsAppStatus>("/v1/whatsapp/session/stop", { method: "POST", body: { provider } });
/** The code gives access to the WhatsApp account: never store or log it. */
export const getWhatsAppQr = (provider: WhatsAppProvider, signal?: AbortSignal) =>
  apiFetch<{ qr: string | null; state: LiveState }>("/v1/whatsapp/session/qr", { searchParams: { provider }, ...(signal ? { signal } : {}) });

export const WHATSAPP_STATUS_KEY = ["whatsapp", "status"] as const;
/** Its own family, which live updates leave alone: the code is asked for only by the open dialog. */
export const whatsappQrKey = (provider: WhatsAppProvider) => ["whatsapp-qr", provider] as const;

/** Everything that depends on which WhatsApp connection there is. */
export function refreshAfterConnectionChange(qc: QueryClient): void {
  for (const key of ["connections", "message-templates", "whatsapp", "conversations"]) void qc.invalidateQueries({ queryKey: [key] });
}
