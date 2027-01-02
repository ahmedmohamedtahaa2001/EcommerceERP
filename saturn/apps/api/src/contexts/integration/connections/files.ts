/** Files customers send: limits and faults, the same for every provider. */
export class FileError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) { super(message); }
}
/** WhatsApp's own limit for a video is 16 MB, for a document 100: that one is opened in WhatsApp. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const tooLarge = () => new FileError("This file is too large to open here. Open it in WhatsApp.", 413, "file-too-large");
export const fileGone = () => new FileError("WhatsApp does not have this file any more.", 404, "file-gone");
export const fileFailed = () => new FileError("WhatsApp did not give the file. Try again.", 502, "file-failed");

/** The body of an answer, and never more than the limit in memory. */
export async function readFile(res: Response, max = MAX_FILE_BYTES): Promise<{ bytes: Buffer; mime: string }> {
  if (!res.body) throw fileFailed();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.byteLength;
      if (size > max) throw tooLarge();
      parts.push(part);
    }
  } catch (error) {
    throw error instanceof FileError ? error : fileFailed();
  }
  return { bytes: Buffer.concat(parts), mime: (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase() };
}
