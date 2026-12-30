import { downloadFile } from "./client";
import { filenameFromDisposition } from "./download";

export const EXPORT_RESOURCES = [
  "orders",
  "products",
  "inventory",
  "customers",
] as const;
export type ExportResource = (typeof EXPORT_RESOURCES)[number];

/** Downloads `GET /v1/exports/:resource.csv` and returns the file with its server-chosen name. */
export async function downloadExport(
  resource: ExportResource,
  filters: Record<string, string | undefined> = {},
): Promise<{ blob: Blob; filename: string }> {
  const set = Object.entries(filters).filter((f): f is [string, string] => f[1] !== undefined);
  const query = set.length > 0 ? `?${new URLSearchParams(set).toString()}` : "";
  const { blob, disposition } = await downloadFile(`/v1/exports/${resource}.csv${query}`);
  return {
    blob,
    filename: filenameFromDisposition(disposition, `${resource}.csv`),
  };
}

/** Hands a downloaded file to the browser. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
