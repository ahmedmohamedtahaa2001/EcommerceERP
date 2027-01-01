import type { OrderLine, OrderSync } from "../../lib/api/orders";

/** "Shirt · M / Blue" in the reader's language; undefined when this person may not see products. */
export function lineName(line: Pick<OrderLine, "product">, locale: string): string | undefined {
  const p = line.product;
  if (!p) return undefined;
  const name = locale === "ar" ? p.nameAr || p.nameEn : p.nameEn || p.nameAr;
  return p.options ? `${name} · ${p.options}` : name;
}

/** Steps that can't be taken back on this page, so they are asked once more. */
export const FINAL_MOVES: ReadonlySet<string> = new Set(["shipped", "out_for_delivery", "delivered", "returned_to_sender", "closed"]);

/** The last day whose orders have waited three full days by now. */
export function lateDay(now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 4);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type StoreItem = OrderSync["items"][number];
/** An item as the store names it, with its size. */
export const storeItemName = (i: Pick<StoreItem, "title" | "size">): string => (i.size ? `${i.title} · ${i.size}` : i.title);
