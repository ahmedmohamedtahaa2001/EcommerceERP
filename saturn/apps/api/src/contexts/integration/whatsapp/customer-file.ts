import { FileError } from "../connections/files";
import type { ProviderFetch } from "../connections/providers";
import type { ConnectionService } from "../connections/service";
import { whatsAppAdapters } from "./gateway";

/** What a browser may open in the console; anything else is only downloaded. */
const SHOWN = new Set(["image/jpeg", "image/png", "image/webp", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "video/mp4", "video/3gpp", "application/pdf"]);

/** A customer's file, fetched from whoever brought it when somebody opens it. SATURN keeps no copy. */
export async function customerFile(
  deps: { connections: Pick<ConnectionService, "credentialsFor">; fetch?: ProviderFetch }, tenantId: string, fileId: string,
): Promise<{ bytes: Buffer; mime: string; shown: boolean }> {
  // A file stays with its provider, also after the business changed to the other one.
  const provider = fileId.startsWith("openwa:") ? "whatsapp_openwa" : "whatsapp_cloud";
  const adapter = whatsAppAdapters(deps.fetch).find((a) => a.id === provider)!;
  const account = await deps.connections.credentialsFor(tenantId, provider);
  if (!account) throw new FileError("Connect WhatsApp first.", 409, "not-connected");
  const { bytes, mime } = await adapter.file(account, fileId);
  const shown = SHOWN.has(mime);
  return { bytes, mime: shown ? mime : "application/octet-stream", shown };
}
