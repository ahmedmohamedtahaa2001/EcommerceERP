import { describe, expect, it } from "vitest";

import { mapShopifyProduct, planProductFiles } from "../src/contexts/integration/integrations/shopify/product-sync";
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

describe("planProductFiles", () => {
  const existing = [
    { id: "gid://shopify/MediaImage/1", url: "https://cdn.shopify.com/a.jpg?v=1" },
    { id: "gid://shopify/MediaImage/2", url: "https://cdn.shopify.com/b.jpg?v=9" },
  ];

  it("keeps known images by id (ignoring ?v=) and sends new ones by URL", () => {
    expect(
      planProductFiles(["https://cdn.shopify.com/b.jpg", "https://example.com/new.png"], existing),
    ).toEqual([
      { id: "gid://shopify/MediaImage/2" },
      { originalSource: "https://example.com/new.png", contentType: "IMAGE" },
    ]);
  });

  it("drops duplicates and leaves removed images out", () => {
    expect(
      planProductFiles(["https://cdn.shopify.com/a.jpg?v=1", "https://cdn.shopify.com/a.jpg?v=2"], existing),
    ).toEqual([{ id: "gid://shopify/MediaImage/1" }]);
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
