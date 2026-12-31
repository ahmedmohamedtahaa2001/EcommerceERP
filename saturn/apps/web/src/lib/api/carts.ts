import { apiFetch } from "./client";

export interface CartSettings {
  enabled: boolean;
  audience: "opted_in" | "not_opted_out" | null;
  firstDelayMinutes: number;
  followUpHours: number;
  maxSends: number;
  maxAgeHours: number;
  since: string | null;
}
export interface CartRow {
  id: string;
  customerName: string | null;
  phone: string | null;
  items: { title: string; quantity: number }[];
  total: number;
  currency: string;
  recoveryUrl: string | null;
  abandonedAt: string;
  status: "pending" | "sent" | "recovered" | "skipped" | "expired" | "uncertain";
  sends: number;
  lastSentAt: string | null;
  nextTryAt: string | null;
  skipReason: string | null;
  lastError: string | null;
  recoveredAt: string | null;
  recoveredOrderId: string | null;
  reminders: { nth: number; status: string; at: string; delivery: string | null; error: string | null }[];
}
export interface CartRunReport {
  fetched: number; recovered: number; sent: number; skipped: number; expired: number; failed: number; held: number;
  dryRun: boolean; truncated: boolean; errors: string[];
  would: { id: string; name: string | null; phone: string | null; nth: number; text: string | null }[];
}
export interface CartStats { days: number; carts: number; messaged: number; recovered: number; recoveredAfterMessage: number; recoveredValue: number; currency: string | null }

type Stored = { settings: CartSettings; missing: string[] };
export const getCartSettings = () => apiFetch<Stored>("/v1/cart-recovery/settings");
export const saveCartSettings = (body: Partial<CartSettings>) => apiFetch<Stored>("/v1/cart-recovery/settings", { method: "PUT", body });
export const listCarts = (status: string) => apiFetch<{ carts: CartRow[] }>("/v1/cart-recovery", { searchParams: { status: status || undefined, limit: "100" } });
export const getCartStats = () => apiFetch<CartStats>("/v1/cart-recovery/stats", { searchParams: { days: "30" } });
/** Only looks: nothing is sent. */
export const tryCarts = () => apiFetch<CartRunReport>("/v1/cart-recovery/run", { method: "POST", body: { dryRun: true } });
export const settleCart = (id: string, outcome: "arrived" | "closed") => apiFetch(`/v1/cart-recovery/${encodeURIComponent(id)}/settle`, { method: "POST", body: { outcome } });

export interface MessageRules { perDay: number; perWeek: number; keepDays: number | null }
export const getMessageRules = () => apiFetch<MessageRules>("/v1/automation/message-rules");
export const saveMessageRules = (body: MessageRules) => apiFetch<MessageRules>("/v1/automation/message-rules", { method: "PUT", body });

export interface TeamNotices {
  settings: { enabled: boolean; alerts: boolean; approvals: boolean; lang: "ar" | "en"; since: string | null };
  recent: { id: string; kind: "alert" | "approval"; status: string; error: string | null; at: string }[];
}
export const getTeamNotices = () => apiFetch<TeamNotices>("/v1/team-notices");
export const saveTeamNotices = (body: Partial<TeamNotices["settings"]>) => apiFetch<TeamNotices>("/v1/team-notices", { method: "PUT", body });
