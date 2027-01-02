const cleanText = (s: string) => s.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "");
function clean(v: unknown): unknown {
  if (typeof v === "string") return cleanText(v);
  if (Array.isArray(v)) return v.map(clean);
  if (typeof v === "object" && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanText(k), clean(x)]));
  return v;
}

/** As JSON that Postgres takes: it refuses a zero character and half an emoji, and one of them would lose the whole delivery. Pure. */
export function storable(payload: unknown): string {
  const json = JSON.stringify(payload);
  // JSON writes exactly these two as escapes.
  return /\\u(?:0000|d[89a-f][0-9a-f]{2})/i.test(json) ? JSON.stringify(clean(payload)) : json;
}
