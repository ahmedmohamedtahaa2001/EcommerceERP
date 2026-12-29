import { describe, expect, it } from "vitest";

import { planMedia, planVariants, newProductHandle } from "../src/contexts/integration/integrations/shopify/product-save";
import { mapShopifyProduct } from "../src/contexts/integration/integrations/shopify/product-sync";
import { purgeOrder } from "../src/contexts/platform/platform-admin/service";

const node = {
  id: "gid://shopify/Product/1",
  title: "Linen Shirt",
  descriptionHtml: null,
  vendor: null,
  productType: null,
  tags: [],
  status: "ACTIVE",
  updatedAt: "2026-11-01T10:00:00Z",
  media: {
    nodes: [
      { id: "gid://shopify/MediaImage/1", image: { url: "https://cdn.example/1.jpg?v=3" } },
      { id: "gid://shopify/Video/2", image: null },
    ],
  },
  variants: {
    nodes: [
      {
        id: "gid://shopify/ProductVariant/10",
        sku: "LINEN-M",
        barcode: null,
        price: "499.00",
        inventoryItem: { id: "gid://shopify/InventoryItem/10" },
        selectedOptions: [{ name: "Size", value: "M" }],
      },
    ],
  },
};

describe("mapShopifyProduct: compare-at price and media", () => {
  it("reads the compare-at price in minor units and keeps only images", () => {
    const withCompare = {
      ...node,
      variants: { nodes: [{ ...node.variants.nodes[0]!, compareAtPrice: "650.00" }] },
    };
    const mapped = mapShopifyProduct(withCompare, [])!;
    expect(mapped.variants[0]!.compareAtPriceMinor).toBe(65000);
    expect(mapped.images).toEqual(["https://cdn.example/1.jpg?v=3"]);
  });

  it("keeps the old hash for a variant with no compare-at price", () => {
    const without = mapShopifyProduct(node, [])!;
    const explicitNull = mapShopifyProduct(
      { ...node, variants: { nodes: [{ ...node.variants.nodes[0]!, compareAtPrice: null }] } },
      [],
    )!;
    const withOne = mapShopifyProduct(
      { ...node, variants: { nodes: [{ ...node.variants.nodes[0]!, compareAtPrice: "1.00" }] } },
      [],
    )!;
    expect(explicitNull.hash).toBe(without.hash);
    expect(withOne.hash).not.toBe(without.hash);
  });
});

describe("planMedia", () => {
  const a = { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/a.jpg?v=1" };
  const video = { id: "gid://shopify/Video/1", url: null };
  const b = { id: "gid://shopify/MediaImage/2", url: "https://cdn.shopify.com/b.jpg?v=9" };
  const A = "https://cdn.shopify.com/a.jpg";
  const B = "https://cdn.shopify.com/b.jpg";
  const NEW = "https://example.com/new.png";
  const added = { originalSource: NEW, contentType: "IMAGE" };

  it("changes nothing when both sides hold the same images (ignoring ?v= and duplicates)", () => {
    expect(planMedia([A, `${A}?v=7`, B], [a, video, b], [])).toBeNull();
  });
  it("adds a new image by URL and keeps everything Shopify has in its place", () => {
    expect(planMedia([A, B, NEW], [a, video, b], [])).toEqual([{ id: a.id }, { id: video.id }, { id: b.id }, added]);
    expect(planMedia([NEW, A, B], [video, a, b], [])).toEqual([{ id: video.id }, added, { id: a.id }, { id: b.id }]);
  });
  it("removes only the image a person removed; one SATURN merely doesn't know stays", () => {
    expect(planMedia([A], [a, video, b], [B])).toEqual([{ id: a.id }, { id: video.id }]);
    expect(planMedia([A], [a, video, b], [])).toBeNull();
    expect(planMedia([A, B], [a, video, b], [B])).toBeNull(); // removed, then put back
  });
  it("follows a new order", () => {
    expect(planMedia([B, A], [a, b], [])).toEqual([{ id: b.id }, { id: a.id }]);
  });
});

describe("planVariants", () => {
  const remote = (id: string, sku: string, size: string, price = "10.00") => ({
    id, sku, barcode: null, price, compareAtPrice: null, inventoryItem: null, selectedOptions: [{ name: "Size", value: size }],
  });
  const wanted = (id: string | undefined, sku: string, size: string, price = "10.00") => ({
    ...(id ? { id } : {}), sku, barcode: null, price, compareAtPrice: null, optionValues: [{ optionName: "Size", name: size }],
  });
  const none = new Set<string>();

  it("names only what differs, and never a variant SATURN doesn't know", () => {
    expect(planVariants([remote("1", "S", "S"), remote("2", "M", "M"), remote("9", "LATE", "XL")], [wanted("1", "S", "S"), wanted("2", "M", "M", "12.00")], none))
      .toEqual({ create: [], update: [{ id: "2", price: "12.00" }], remove: [], optionsDiffer: false });
  });
  it("finds a variant an earlier try created by its SKU instead of adding it again", () => {
    expect(planVariants([remote("1", "S", "S"), remote("2", "M", "M")], [wanted("1", "S", "S"), wanted(undefined, "M", "M")], none))
      .toMatchObject({ create: [], update: [], remove: [] });
  });
  it("deletes only what a person deleted, and doesn't bring back what was deleted in Shopify", () => {
    expect(planVariants([remote("1", "S", "S"), remote("2", "M", "M")], [wanted("1", "S", "S"), wanted("3", "L", "L")], new Set(["2", "7"])))
      .toMatchObject({ create: [], update: [], remove: ["2"] });
  });
  it("sees a new option, but not a new value, as a change of options", () => {
    const color = { ...wanted("1", "S", "S"), optionValues: [{ optionName: "Size", name: "S" }, { optionName: "Color", name: "Red" }] };
    expect(planVariants([remote("1", "S", "S")], [color], none).optionsDiffer).toBe(true);
    expect(planVariants([remote("1", "S", "S")], [wanted("1", "S", "Small")], none)).toMatchObject({ optionsDiffer: false, update: [{ id: "1" }] });
  });
});

describe("newProductHandle", () => {
  it("is readable, fixed for one product and different for another", () => {
    expect(newProductHandle("Linen Shirt (New!)", "3f9a2c11-0000-4000-8000-000000000000")).toBe("linen-shirt-new-3f9a2c11");
    expect(newProductHandle("قميص", "3f9a2c12-0000-4000-8000-000000000000")).toBe("product-3f9a2c12");
  });
});

describe("purgeOrder", () => {
  it("empties referencing tables before the tables they reference", () => {
    const order = purgeOrder(
      ["variants", "order_lines", "orders", "products", "stock_movements", "locations"],
      [
        { child: "order_lines", parent: "variants" },
        { child: "order_lines", parent: "orders" },
        { child: "variants", parent: "products" },
        { child: "stock_movements", parent: "variants" },
        { child: "stock_movements", parent: "locations" },
        { child: "variants", parent: "organizations" },
        { child: "products", parent: "products" },
      ],
    );
    const at = (t: string) => order.indexOf(t);
    expect(order).toHaveLength(6);
    expect(at("order_lines")).toBeLessThan(at("variants"));
    expect(at("order_lines")).toBeLessThan(at("orders"));
    expect(at("stock_movements")).toBeLessThan(at("variants"));
    expect(at("stock_movements")).toBeLessThan(at("locations"));
    expect(at("variants")).toBeLessThan(at("products"));
  });

  it("puts tables in a reference cycle last instead of looping", () => {
    const order = purgeOrder(
      ["a", "b", "c"],
      [
        { child: "a", parent: "b" },
        { child: "b", parent: "a" },
      ],
    );
    expect(order).toEqual(["c", "a", "b"]);
  });
});
