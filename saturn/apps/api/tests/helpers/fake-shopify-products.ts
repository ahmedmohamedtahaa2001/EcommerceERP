/**
 * An in-memory Shopify for product tests. It follows the documented rules
 * SATURN depends on:
 * - `variants(first: N, after: cursor)` returns at most N (never over 250);
 * - `productSet` replaces the variant list: a variant that isn't in the
 *   input is DELETED, one without an id is created
 *   (https://shopify.dev/docs/api/admin-graphql/2026-01/mutations/productSet);
 * - the bulk variant calls change, add or delete only the variants they name;
 * - `files` replaces the media list too, but only when it is given;
 * - userErrors mean nothing changed;
 * - with `maxInputItems` set, a longer input list is an error
 *   (https://shopify.dev/docs/api/usage/limits: 250 on every API).
 */
export interface FakeVariant {
  id: string;
  sku: string | null;
  price: string;
  size: string;
}
export interface FakeProduct {
  id: string;
  handle?: string;
  title: string;
  tags: string[];
  updatedAt: string;
  variants: FakeVariant[];
  descriptionHtml: string;
  status: string;
  media: FakeMedia[];
  /** Option values that exist before a variant uses them. */
  addedValues?: string[];
}
/** `url: null` is a video or 3D model: listed with an id, without an image. */
export interface FakeMedia {
  id: string;
  url: string | null;
}
type Json = Record<string, unknown>;
type Call = { op: string; query: string; variables: Json };

interface SetInput {
  handle?: string;
  title?: string;
  tags?: string[];
  descriptionHtml?: string;
  status?: string;
  files?: Array<{ id?: string; originalSource?: string }>;
  variants?: Array<{ id?: string; sku: string; price: string; optionValues: Array<{ name: string }> }>;
}

interface BulkVariant {
  id?: string;
  price?: string;
  inventoryItem?: { sku: string };
  optionValues?: Array<{ name: string }>;
}

export function manyVariants(count: number, prefix = "SKU"): FakeVariant[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `gid://shopify/ProductVariant/${prefix}${i + 1}`,
    sku: `${prefix}-${String(i + 1).padStart(4, "0")}`,
    price: "100.00",
    size: `S${i + 1}`,
  }));
}

export class FakeShopify {
  readonly products = new Map<string, FakeProduct>();
  readonly calls: Call[] = [];
  /** Every change Shopify accepted, in order. */
  readonly accepted: Call[] = [];
  /** Every change is refused with this message and does nothing. */
  rejectWith: string | null = null;
  maxInputItems: number | null = 250;
  /** Replaces the answer of one call (a failure, a cut-off body…); null keeps the normal one. */
  intercept: ((call: Call) => Response | null | Promise<Response | null>) | null = null;
  private clock = Date.parse("2026-12-01T00:00:00Z");
  private created = 0;

  add(id: string, variants: FakeVariant[], title = "Tee"): FakeProduct {
    const product = { id: `gid://shopify/Product/${id}`, title, tags: [], updatedAt: this.tick(), variants, descriptionHtml: "", status: "ACTIVE", media: [] as FakeMedia[] };
    this.products.set(product.id, product);
    return product;
  }

  /** What Shopify would do with this call, for a test that then loses the answer. */
  apply(call: Call): Response {
    return Response.json({ data: this.answer(call) });
  }

  /** Someone edits the product in Shopify's admin. */
  edit(product: FakeProduct, change: (p: FakeProduct) => void): void {
    change(product);
    product.updatedAt = this.tick();
  }

  count(op: string): number {
    return this.calls.filter((c) => c.op === op).length;
  }

  /** How many changes were sent, whatever came of them. */
  get writes(): number {
    return this.calls.filter((c) => /^\s*mutation/.test(c.query)).length;
  }

  private tick(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  private connection(product: FakeProduct, query: string, after: string | null) {
    const asked = Number(/variants\(first: (\d+)/.exec(query)![1]);
    if (asked > 250) throw new Error("Shopify pages hold at most 250");
    const from = after === null ? 0 : Number(after);
    const nodes = product.variants.slice(from, from + asked);
    const end = from + nodes.length;
    return {
      pageInfo: { hasNextPage: end < product.variants.length, endCursor: nodes.length > 0 ? String(end) : null },
      nodes: nodes.map((v) => ({
        id: v.id,
        sku: v.sku,
        barcode: null,
        price: v.price,
        compareAtPrice: null,
        inventoryItem: { id: v.id.replace("ProductVariant", "InventoryItem") },
        selectedOptions: [{ name: "Size", value: v.size }],
      })),
    };
  }

  private node(p: FakeProduct, query: string) {
    return {
      id: p.id,
      title: p.title,
      descriptionHtml: p.descriptionHtml,
      vendor: "",
      productType: "",
      tags: p.tags,
      status: p.status,
      updatedAt: p.updatedAt,
      media: this.media(p),
      variantsCount: { count: p.variants.length, precision: "EXACT" },
      variants: this.connection(p, query, null),
    };
  }

  private media(p: FakeProduct) {
    return { nodes: p.media.slice(0, 50).map((m) => ({ id: m.id, ...(m.url ? { image: { url: m.url } } : {}) })) };
  }

  private mediaPage(p: FakeProduct, after: string | null) {
    const from = Number(after ?? 0);
    const nodes = p.media.slice(from, from + 250);
    const end = from + nodes.length;
    return {
      pageInfo: { hasNextPage: end < p.media.length, endCursor: String(end) },
      nodes: nodes.map((m) => ({ id: m.id, ...(m.url ? { image: { url: m.url } } : {}) })),
    };
  }

  private confirm(p: FakeProduct) {
    return { product: { id: p.id, updatedAt: p.updatedAt }, userErrors: [] };
  }

  private change(call: Call): Json {
    const { op, variables } = call;
    const refuse = (message: string) => ({ [op]: { product: null, userErrors: [{ field: null, message }] } });
    if (this.rejectWith) return refuse(this.rejectWith);
    const variant = (v: BulkVariant) => ({ sku: v.inventoryItem?.sku, price: v.price, size: v.optionValues?.[0]?.name });
    const defined = (o: Json) => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined));
    let product: FakeProduct;
    if (op === "syncProductSet") {
      const input = structuredClone(variables.input) as SetInput;
      const identifier = variables.identifier as { id?: string; handle?: string } | null;
      const found = [...this.products.values()].find((p) => p.id === identifier?.id || (identifier?.handle && p.handle === identifier.handle));
      if (!found && identifier?.id) return refuse("Product does not exist");
      product = found ?? this.add(`new${++this.created}`, []);
      const { files, variants, title, tags, descriptionHtml, status, handle } = input;
      Object.assign(product, defined({ title, tags, descriptionHtml, status, handle }));
      if (files) {
        const had = new Map(product.media.map((m) => [m.id, m]));
        product.media = files.map((f) => had.get(f.id ?? "") ?? { id: `gid://shopify/MediaImage/new${++this.created}`, url: f.originalSource ?? null });
      }
      // The list is replaced: whatever is not named here is gone.
      if (variants) {
        product.variants = variants.map((v) => ({
          id: v.id ?? `gid://shopify/ProductVariant/new${++this.created}`,
          sku: v.sku,
          price: v.price,
          size: v.optionValues[0]!.name,
        }));
      }
    } else {
      const id = (variables.productId ?? (variables.product as { id: string }).id) as string;
      const found = this.products.get(id);
      if (!found) return refuse("Product does not exist");
      product = found;
      const list = (variables.variants ?? []) as BulkVariant[];
      if (op === "syncProductFields") Object.assign(product, variables.product);
      if (op === "syncVariantsCreate") {
        if (list.some((v) => product.variants.some((had) => had.size === v.optionValues?.[0]?.name))) return refuse("The variant already exists");
        for (const v of list) product.variants.push({ ...(variant(v) as Omit<FakeVariant, "id">), id: `gid://shopify/ProductVariant/new${++this.created}` });
      }
      if (op === "syncVariantsUpdate") {
        if (list.some((v) => !product.variants.some((had) => had.id === v.id))) return refuse("Product variant does not exist");
        const known = new Set([...product.variants.map((v) => v.size), ...(product.addedValues ?? [])]);
        if (list.some((v) => v.optionValues && !known.has(v.optionValues[0]!.name))) return refuse("Option value does not exist");
        for (const v of list) Object.assign(product.variants.find((had) => had.id === v.id)!, defined(variant(v)));
      }
      if (op === "syncVariantsDelete") {
        const ids = variables.variantsIds as string[];
        product.variants = product.variants.filter((v) => !ids.includes(v.id));
      }
      if (op === "syncOptionValues") product.addedValues = [...(product.addedValues ?? []), ...(variables.values as Array<{ name: string }>).map((v) => v.name)];
    }
    product.updatedAt = this.tick();
    this.accepted.push(structuredClone(call));
    return { [op]: this.confirm(product) };
  }

  private answer(call: Call): Json {
    const { op, query, variables } = call;
    if (op === "syncProducts") {
      return {
        shop: { currencyCode: "EGP" },
        products: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [...this.products.values()].map((p) => this.node(p, query)),
        },
      };
    }
    if (/^\s*mutation/.test(query)) return this.change(call);
    const p = this.products.get(variables.id as string);
    if (op === "syncProductVariants") {
      return { product: p ? { updatedAt: p.updatedAt, variants: this.connection(p, query, variables.cursor as string) } : null };
    }
    if (op === "syncProductNode") return { shop: { currencyCode: "EGP" }, product: p ? this.node(p, query) : null };
    if (op === "syncProductMedia") return { product: p ? { media: this.mediaPage(p, variables.cursor as string | null) } : null };
    if (op === "syncProductOptions") {
      const values = p ? [...new Set([...p.variants.map((v) => v.size), ...(p.addedValues ?? [])])] : [];
      return { product: p ? { options: [{ id: "gid://shopify/ProductOption/1", name: "Size", optionValues: values.map((name) => ({ name })) }] } : null };
    }
    throw new Error(`The fake Shopify has no ${op}`);
  }

  readonly fetch = (async (_url: string | URL, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Json };
    const call = { op: /(?:query|mutation) (\w+)/.exec(query)![1]!, query, variables };
    this.calls.push(call);
    const special = await this.intercept?.(call);
    const lists = [(variables.input as SetInput | undefined)?.variants, variables.variants, variables.variantsIds, variables.values] as Array<unknown[] | undefined>;
    const items = Math.max(...lists.map((l) => l?.length ?? 0));
    if (!special && this.maxInputItems !== null && items > this.maxInputItems) {
      return Response.json({ errors: [{ message: `The input array size of ${items} is greater than the maximum allowed of ${this.maxInputItems}.` }] });
    }
    return special ?? new Response(JSON.stringify({ data: this.answer(call) }), { status: 200 });
  }) as typeof fetch;
}
