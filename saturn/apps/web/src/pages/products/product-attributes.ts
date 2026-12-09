export function parseTags(input: string): string[] {
  const tags = input
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
  return [...new Set(tags)];
}

export type ProductSort = "newest" | "name" | "units" | "orders" | "revenue";

/** Orders a product list; sales-based sorts put unsold products last. Pure. */
export function sortProducts<
  P extends { id: string; nameEn: string; createdAt: string },
>(
  products: readonly P[],
  sales: ReadonlyMap<string, { units: number; orders: number; revenueMinor: number }>,
  sort: ProductSort,
): P[] {
  const list = [...products];
  const metric = (p: P, key: "units" | "orders" | "revenueMinor") => sales.get(p.id)?.[key] ?? 0;
  switch (sort) {
    case "name":
      return list.sort((a, b) => a.nameEn.localeCompare(b.nameEn));
    case "units":
      return list.sort((a, b) => metric(b, "units") - metric(a, "units"));
    case "orders":
      return list.sort((a, b) => metric(b, "orders") - metric(a, "orders"));
    case "revenue":
      return list.sort((a, b) => metric(b, "revenueMinor") - metric(a, "revenueMinor"));
    default:
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/** Splits pasted image URLs (one per line or comma-separated), keeping only http(s) ones. */
export function parseImageUrls(input: string): string[] {
  const urls = input
    .split(/[\n,]/)
    .map((url) => url.trim())
    .filter((url) => /^https?:\/\/\S+$/i.test(url));
  return [...new Set(urls)];
}
