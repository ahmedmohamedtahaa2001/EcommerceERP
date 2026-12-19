import { describe, expect, it } from "vitest";

import {
  deletedProductAction,
  mapShopifyProduct,
  planProductPull,
  productGidFromWebhook,
} from "../src/contexts/integration/integrations/shopify/product-sync";

const base = {
  id: "gid://shopify/Product/1",
  title: "Linen Shirt",
  descriptionHtml: "<p>Soft &amp; light</p><p>Breathable</p>",
  vendor: "Je-X",
  productType: "Shirts",
  tags: ["summer"],
  status: "ACTIVE",
  updatedAt: "2026-11-01T10:00:00Z",
  media: { nodes: [{ id: "gid://shopify/MediaImage/1", image: { url: "https://cdn.example/1.jpg" } }] },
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

describe("mapShopifyProduct", () => {
  it("maps status, text, vendor, type and prices in minor units", () => {
    const problems: unknown[] = [];
    const mapped = mapShopifyProduct(base, problems as never)!;
    expect(problems).toEqual([]);
    expect(mapped.status).toBe("active");
    expect(mapped.title).toBe("Linen Shirt");
    expect(mapped.descriptionEn).toBe("Soft & light\nBreathable");
    expect(mapped.brand).toBe("Je-X");
    expect(mapped.category).toBe("Shirts");
    expect(mapped.variants[0]).toMatchObject({ sku: "LINEN-M", priceMinor: 49900, attributes: { Size: "M" } });
  });

  it("maps DRAFT and ARCHIVED statuses", () => {
    const problems: unknown[] = [];
    expect(mapShopifyProduct({ ...base, status: "DRAFT" }, problems as never)!.status).toBe("draft");
    expect(mapShopifyProduct({ ...base, status: "ARCHIVED" }, problems as never)!.status).toBe("archived");
  });

  it("ignores the default title option", () => {
    const problems: unknown[] = [];
    const node = {
      ...base,
      variants: { nodes: [{ ...base.variants.nodes[0]!, sku: "ONE", selectedOptions: [{ name: "Title", value: "Default Title" }] }] },
    };
    expect(mapShopifyProduct(node, problems as never)!.variants[0]!.attributes).toEqual({});
  });

  it("reports variants without a SKU and invalid SKUs instead of importing them", () => {
    const problems: Array<{ code: string }> = [];
    const node = {
      ...base,
      variants: {
        nodes: [
          { ...base.variants.nodes[0]!, sku: "  " },
          { ...base.variants.nodes[0]!, id: "gid://shopify/ProductVariant/11", sku: "bad\u0007sku" },
          { ...base.variants.nodes[0]!, id: "gid://shopify/ProductVariant/13", sku: "x".repeat(101) },
          { ...base.variants.nodes[0]!, id: "gid://shopify/ProductVariant/14", sku: "8031-82-2 / L" },
          { ...base.variants.nodes[0]!, id: "gid://shopify/ProductVariant/12", sku: "OK-1" },
        ],
      },
    };
    const mapped = mapShopifyProduct(node, problems as never)!;
    expect(problems.map((p) => p.code)).toEqual(["missing-sku", "invalid-sku", "invalid-sku"]);
    // Any SKU Shopify holds is kept as it is, spaces and slashes included.
    expect(mapped.variants.map((v) => v.sku)).toEqual(["8031-82-2 / L", "OK-1"]);
  });

  it("skips a product with no usable variant and reports it", () => {
    const problems: Array<{ code: string }> = [];
    const node = { ...base, variants: { nodes: [{ ...base.variants.nodes[0]!, sku: null }] } };
    expect(mapShopifyProduct(node, problems as never)).toBeNull();
    expect(problems.map((p) => p.code)).toEqual(["missing-sku", "no-valid-variants"]);
  });

  it("produces the same hash for identical content and a different hash after an edit", () => {
    const a = mapShopifyProduct(base, [] as never)!;
    const b = mapShopifyProduct({ ...base, updatedAt: "2030-01-01T00:00:00Z" }, [] as never)!;
    expect(b.hash).toBe(a.hash);
    const c = mapShopifyProduct({ ...base, title: "Linen Shirt v2" }, [] as never)!;
    expect(c.hash).not.toBe(a.hash);
  });
});

describe("planProductPull", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it("lists the whole catalog on the first run", () => {
    expect(planProductPull({ pulledAt: null, fullAt: null }, now)).toEqual({ full: true, query: null });
  });

  it("pulls only changes, with ten minutes of overlap, after a recent full listing", () => {
    const plan = planProductPull({ pulledAt: hoursAgo(1), fullAt: hoursAgo(5) }, now);
    expect(plan.full).toBe(false);
    expect(plan.query).toBe("updated_at:>='2026-12-01T10:50:00.000Z'");
  });

  it("lists everything again once the last full listing is a day old", () => {
    expect(planProductPull({ pulledAt: hoursAgo(1), fullAt: hoursAgo(24) }, now).full).toBe(true);
  });

  it("lists everything when asked", () => {
    expect(planProductPull({ pulledAt: hoursAgo(1), fullAt: hoursAgo(1) }, now, true).full).toBe(true);
  });
  it("retries the products the last run failed to save", () => {
    const plan = planProductPull({ pulledAt: hoursAgo(1), fullAt: hoursAgo(5) }, now, false, [
      "gid://shopify/Product/111",
      "gid://shopify/Product/222",
      "gid://shopify/Product/111",
      "not-an-id",
    ]);
    expect(plan.query).toBe("(updated_at:>='2026-12-01T10:50:00.000Z') OR id:111 OR id:222");
  });
});

describe("products/delete webhook", () => {
  it("turns the webhook's id into the product gid links use", () => {
    expect(productGidFromWebhook("7001")).toBe("gid://shopify/Product/7001");
    expect(productGidFromWebhook("gid://shopify/Product/7001")).toBe("gid://shopify/Product/7001");
    expect(productGidFromWebhook(null)).toBeNull();
    expect(productGidFromWebhook("")).toBeNull();
    expect(productGidFromWebhook("abc")).toBeNull();
  });

  it("archives only when Shopify no longer returns the product", () => {
    expect(deletedProductAction(false, "active")).toBe("archive");
    expect(deletedProductAction(false, "draft")).toBe("archive");
    // A late or replayed delete for a product that exists does nothing.
    expect(deletedProductAction(true, "active")).toBe("still-in-shopify");
    expect(deletedProductAction(false, null)).toBe("not-linked");
  });

  it("a delete delivered twice changes nothing the second time", () => {
    const first = deletedProductAction(false, "active");
    expect(first).toBe("archive");
    // After the first, the product is archived.
    expect(deletedProductAction(false, "archived")).toBe("already-archived");
  });
});
