/**
 * Shrinks a photo in the browser to a JPEG data URL (longest side `maxSide`
 * pixels), small enough to store with the pack record (~100–200 KB) without
 * a separate file store.
 */
const MAX_DATA_URL = 700_000;

export async function photoToDataUrl(
  file: File,
  maxSide = 1024,
  quality = 0.72,
): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("not-an-image");
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no-canvas");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  // Stay well under the API's 1 MB request limit, even for busy photos.
  let q = quality;
  let url = canvas.toDataURL("image/jpeg", q);
  while (url.length > MAX_DATA_URL && q > 0.35) {
    q -= 0.12;
    url = canvas.toDataURL("image/jpeg", q);
  }
  if (url.length > MAX_DATA_URL) throw new Error("too-large");
  return url;
}
