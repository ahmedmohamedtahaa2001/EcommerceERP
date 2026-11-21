import { apiFetch, downloadFile } from "./client";

export type ColumnType = "text" | "number" | "money" | "percent" | "date";
export interface LibraryReport {
  id: string;
  category: "sales" | "delivery" | "customers" | "stock" | "team" | "money";
  question: { ar: string; en: string };
  columns: { key: string; label: { ar: string; en: string }; type: ColumnType }[];
}
export interface LibraryResult {
  id: string;
  from: string;
  to: string;
  columns: LibraryReport["columns"];
  rows: Record<string, string | number | null>[];
}
const qs = (r: Record<string, string>) => new URLSearchParams(r).toString();
export const listLibrary = () => apiFetch<{ reports: LibraryReport[] }>("/v1/report-library");
export const runLibraryReport = (id: string, from: string, to: string) =>
  apiFetch<LibraryResult>(`/v1/report-library/${encodeURIComponent(id)}?${qs({ from, to })}`);
export const exportLibraryReport = (id: string, from: string, to: string, format: "xlsx" | "csv", lang: "ar" | "en") =>
  downloadFile(`/v1/report-library/${encodeURIComponent(id)}/export?${qs({ from, to, format, lang })}`);
