import { apiFetch } from "./client";

export const RECIPE_KEYS = ["order_confirmed", "order_shipped", "cash_reminder", "refused_alert", "return_alert"] as const;
export type RecipeKey = (typeof RECIPE_KEYS)[number];
export interface RecipeSettings {
  lang: "ar" | "en";
  recipes: Record<RecipeKey, { enabled: boolean; ar: string; en: string }>;
}
export interface RecipeRun {
  id: string;
  recipe: RecipeKey;
  status: "sent" | "simulated" | "skipped" | "failed";
  channel: string | null;
  recipient: string | null;
  detail: string | null;
  createdAt: string;
  orderNumber: string | null;
  orderId: string | null;
}
export const getRecipes = () => apiFetch<RecipeSettings>("/v1/recipes");
export const saveRecipes = (s: RecipeSettings) => apiFetch<RecipeSettings>("/v1/recipes", { method: "PUT", body: s });
export const getRecipeRuns = () => apiFetch<{ runs: RecipeRun[] }>("/v1/recipes/runs");
export const runRecipesNow = () => apiFetch<{ runs: number }>("/v1/recipes/run-now", { method: "POST", body: {} });
