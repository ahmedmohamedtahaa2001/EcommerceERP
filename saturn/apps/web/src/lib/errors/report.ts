import { apiFetch } from "../api/client";

/** A short code the user can read out or paste, e.g. "E-7K3F9Q". */
export function makeReference(): string {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code = "";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  for (const b of bytes) code += alphabet[b % alphabet.length];
  return `E-${code}`;
}

/** True when a page's code failed to download (usually: a new version was deployed). */
export function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk|ChunkLoadError|error loading dynamically imported module/i.test(
    message,
  );
}

export interface ClientErrorReport {
  reference: string;
  kind: "crash" | "report";
  message: string;
  stack?: string | undefined;
  note?: string | undefined;
}

/**
 * Sends a crash (or a problem the user chose to report) to the server, where
 * it is logged and kept in the audit log under its reference. Never throws:
 * reporting must not cause a second error.
 */
export async function reportClientError(report: ClientErrorReport): Promise<boolean> {
  try {
    await apiFetch("/v1/client-errors", {
      method: "POST",
      body: { ...report, page: window.location.pathname },
    });
    return true;
  } catch {
    return false;
  }
}
