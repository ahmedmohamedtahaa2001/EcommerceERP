import { describe, expect, it } from "vitest";

import {
  IncompleteVariantsError,
  readAllVariants,
  unsafeToSend,
  type ProductWithVariants,
  type ShopifyVariantNode,
  type VariantPage,
} from "../src/contexts/integration/integrations/shopify/product-variants";

const T = "2026-12-01T00:00:00Z";
const v = (n: number, sku: string | null = `S-${n}`): ShopifyVariantNode => ({
  id: `v${n}`, sku, barcode: null, price: "1.00", inventoryItem: null, selectedOptions: [{ name: "Size", value: `size ${n}` }],
});
const connection = (nodes: ShopifyVariantNode[], next: string | null = null) => ({
  pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes,
});
const product = (nodes: ShopifyVariantNode[], next: string | null, count?: number): ProductWithVariants => ({
  id: "p", updatedAt: T, variants: connection(nodes, next),
  ...(count === undefined ? {} : { variantsCount: { count, precision: "EXACT" } }),
});
const never = async (): Promise<VariantPage> => {
  throw new Error("no further page expected");
};

describe("readAllVariants: every variant, or an error", () => {
  it("one page needs no further call", async () => {
    expect(await readAllVariants(product([v(1), v(2)], null, 2), never)).toHaveLength(2);
  });

  it("follows each cursor to the last page, in order", async () => {
    const asked: string[] = [];
    const all = await readAllVariants(product([v(1)], "a", 3), async (_id, cursor) => {
      asked.push(cursor);
      return { updatedAt: T, variants: cursor === "a" ? connection([v(2)], "b") : connection([v(3)]) };
    });
    expect(all.map((x) => x.id)).toEqual(["v1", "v2", "v3"]);
    expect(asked).toEqual(["a", "b"]);
  });

  const broken: Array<[string, ProductWithVariants, () => Promise<VariantPage>]> = [
    ["no pageInfo", { id: "p", updatedAt: T, variants: { nodes: [v(1)] } } as unknown as ProductWithVariants, never],
    ["no variants at all", { id: "p", updatedAt: T } as unknown as ProductWithVariants, never],
    ["a null variant", product([null as unknown as ShopifyVariantNode], null), never],
    ["more pages but no cursor", { ...product([v(1)], null), variants: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [v(1)] } }, never],
    ["a cursor that repeats", product([v(1)], "a"), async () => ({ updatedAt: T, variants: connection([v(2)], "a") })],
    ["a missing further page", product([v(1)], "a"), async () => null],
    ["a further page without variants", product([v(1)], "a"), async () => ({ updatedAt: T }) as unknown as VariantPage],
    ["a product changed between pages", product([v(1)], "a"), async () => ({ updatedAt: "later", variants: connection([v(2)]) })],
    ["a variant listed twice", product([v(1)], "a"), async () => ({ updatedAt: T, variants: connection([v(1)]) })],
    ["fewer variants than Shopify counts", product([v(1)], null, 2), never],
  ];
  it.each(broken)("refuses %s", async (_name, node, page) => {
    await expect(readAllVariants(node, page)).rejects.toBeInstanceOf(IncompleteVariantsError);
  });

  it("passes a failed page's own error on", async () => {
    await expect(readAllVariants(product([v(1)], "a"), async () => Promise.reject(new Error("HTTP 500")))).rejects.toThrow("HTTP 500");
  });
});

describe("unsafeToSend: nothing may disappear from the store by omission", () => {
  const here = (n: number, sku = `S-${n}`) => ({ sku, shopify_variant_id: `v${n}` });

  it("is safe when SATURN holds every Shopify variant, plus new ones", () => {
    expect(unsafeToSend([v(1), v(2)], [here(1), here(2), { sku: "NEW", shopify_variant_id: null }], new Set())).toBeNull();
  });
  it("names the variants SATURN does not have", () => {
    const e = unsafeToSend([v(1), v(2)], [here(1)], new Set());
    expect(e?.code).toBe("variants-missing-in-saturn");
    expect(e?.message).toContain("S-2");
  });
  it("lets a person's own deletion through, and only that one", () => {
    expect(unsafeToSend([v(1), v(2)], [here(1)], new Set(["v2"]))).toBeNull();
    expect(unsafeToSend([v(1), v(2), v(3)], [here(1)], new Set(["v2"]))?.code).toBe("variants-missing-in-saturn");
  });
  it.each([null, "", "  "])("refuses a Shopify variant whose SKU is %j, even one SATURN is linked to", (sku) => {
    const e = unsafeToSend([v(1), v(2, sku)], [here(1), here(2)], new Set());
    expect(e?.code).toBe("variant-without-sku");
    expect(e?.message).toContain("size 2");
  });
  it("refuses a SATURN variant without a SKU", () => {
    expect(unsafeToSend([v(1)], [here(1, " ")], new Set())?.code).toBe("variant-without-sku");
  });
});
