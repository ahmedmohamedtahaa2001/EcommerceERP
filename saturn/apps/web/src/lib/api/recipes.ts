import { apiFetch } from "./client";

export const RECIPE_KEYS = ["order_confirmed", "order_shipped", "cash_reminder", "refused_alert", "return_alert"] as const;
export type RecipeKey = (typeof RECIPE_KEYS)[number];
export interface RecipeSettings {
  lang: "ar" | "en";
  recipes: Record<RecipeKey, { enabled: boolean; ar: string; en: string; template?: string }>;
}
export interface RecipeRun {
  id: string;
  recipe: RecipeKey;
  /** "accepted": the provider took it. Only "delivered" and "read" mean it arrived. */
  state: "queued" | "sending" | "accepted" | "sent" | "delivered" | "read" | "failed" | "uncertain" | "skipped" | "not_connected" | "simulated";
  channel: string | null;
  recipient: string | null;
  code: string | null;
  detail: string | null;
  body: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  canRetry: boolean;
  createdAt: string;
  orderNumber: string | null;
  orderId: string | null;
}
export const getRecipes = () => apiFetch<RecipeSettings>("/v1/recipes");
export const saveRecipes = (s: RecipeSettings) => apiFetch<RecipeSettings>("/v1/recipes", { method: "PUT", body: s });
export const getRecipeRuns = (problems = false) => apiFetch<{ runs: RecipeRun[] }>(`/v1/recipes/runs${problems ? "?view=problems" : ""}`);
export const getMessageOptions = () => apiFetch<{ enabled: boolean }>("/v1/confirmations/message-options");
export const saveMessageOptions = (enabled: boolean) => apiFetch<{ enabled: boolean }>("/v1/confirmations/message-options", { method: "PUT", body: { enabled } });
export const retryRecipeRun = (id: string, mayRepeat: boolean) =>
  apiFetch(`/v1/recipes/runs/${encodeURIComponent(id)}/retry`, { method: "POST", body: { mayRepeat } });
export const settleRecipeRun = (id: string, outcome: "arrived" | "closed") =>
  apiFetch(`/v1/recipes/runs/${encodeURIComponent(id)}/settle`, { method: "POST", body: { outcome } });
export const runRecipesNow = () => apiFetch<{ runs: number }>("/v1/recipes/run-now", { method: "POST", body: {} });
