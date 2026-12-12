import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  guardShopifyWrites,
  isMutation,
  isWebhookOnly,
  refusal,
  ShopifyReadOnlyError,
  asPersonEdit,
  mayWrite,
  writableShops,
} from "../src/contexts/integration/integrations/shopify/write-guard";

const SHOP = "je-x-store.myshopify.com";
const GQL = new URL(`https://${SHOP}/admin/api/2026-01/graphql.json`);
const none = () => false;
const body = (query: string) => JSON.stringify({ query, variables: {} });

/** Every GraphQL mutation document written in the Shopify integration. */
function mutationsInSource(): Array<{ file: string; doc: string }> {
  const dir = join(__dirname, "../src/contexts/integration/integrations/shopify");
  const out: Array<{ file: string; doc: string }> = [];
  for (const file of ["pending-writes.ts", "order-edits.ts", "cost-sync.ts", "customer-sync.ts", "order-sync.ts", "outbound.ts", "product-sync.ts", "stock-sync.ts", "webhook-registration.ts"]) {
    const src = readFileSync(join(dir, file), "utf8");
    for (const m of src.matchAll(/`\s*(mutation[\s\S]*?)`/g)) out.push({ file, doc: m[1]! });
  }
  return out;
}

describe("Shopify write guard", () => {
  it("lets reads, the token request and other hosts through", () => {
    expect(refusal(GQL, "POST", body("query { shop { name } }"), none)).toBeNull();
    expect(refusal(new URL(`https://${SHOP}/admin/api/2026-01/orders.json`), "GET", undefined, none)).toBeNull();
    expect(refusal(new URL(`https://${SHOP}/admin/oauth/access_token`), "POST", "grant_type=client_credentials", none)).toBeNull();
    expect(refusal(new URL("https://app.bosta.co/api/v2/deliveries"), "POST", "{}", none)).toBeNull();
  });

  it("refuses every store-data mutation SATURN can send, and allows only webhook registration", () => {
    const docs = mutationsInSource();
    expect(docs.length).toBeGreaterThanOrEqual(10);
    for (const { file, doc } of docs) {
      expect(isMutation(doc), file).toBe(true);
      const refused = refusal(GQL, "POST", body(doc), none);
      if (file === "webhook-registration.ts") expect(refused, doc).toBeNull();
      else expect(refused, `${file}: ${doc.slice(0, 80)}`).toBeInstanceOf(ShopifyReadOnlyError);
    }
  });

  it("refuses REST writes and unreadable bodies", () => {
    const rest = new URL(`https://${SHOP}/admin/api/2026-01/products/1.json`);
    for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(refusal(rest, verb, "{}", none)).toBeInstanceOf(ShopifyReadOnlyError);
    }
    expect(refusal(GQL, "POST", "not json", none)).toBeInstanceOf(ShopifyReadOnlyError);
  });

  it("does not let a store-data mutation ride along with a webhook one", () => {
    const mixed = `mutation { webhookSubscriptionCreate(topic: ORDERS_CREATE, webhookSubscription: {callbackUrl: "x"}) { userErrors { message } } orderCancel(orderId: "1") { orderCancelUserErrors { message } } }`;
    expect(isWebhookOnly(mixed)).toBe(false);
    expect(refusal(GQL, "POST", body(mixed), none)).toBeInstanceOf(ShopifyReadOnlyError);
  });

  it("allows writes only to stores listed in SHOPIFY_WRITE_SHOPS", () => {
    expect(writableShops({})(SHOP)).toBe(false);
    expect(writableShops({ SHOPIFY_WRITE_SHOPS: "dev.myshopify.com" })(SHOP)).toBe(false);
    expect(writableShops({ SHOPIFY_WRITE_SHOPS: "dev.myshopify.com, JE-X-store.myshopify.com" })(SHOP)).toBe(true);
    expect(writableShops({ SHOPIFY_WRITE_SHOPS: "*" })(SHOP)).toBe(true);
  });

  it("throws before the request leaves the server", async () => {
    let sent = 0;
    const inner = (async () => {
      sent += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const guarded = guardShopifyWrites(inner, none);
    await expect(
      guarded(GQL.toString(), { method: "POST", body: body("mutation { productDelete(input: {id: \"1\"}) { deletedProductId } }") }),
    ).rejects.toBeInstanceOf(ShopifyReadOnlyError);
    expect(sent).toBe(0);
    await guarded(GQL.toString(), { method: "POST", body: body("{ shop { name } }") });
    expect(sent).toBe(1);
  });

  it("lets a store change out only while a person's edit is being sent", async () => {
    const env = {} as NodeJS.ProcessEnv;
    const may = mayWrite(env);
    expect(may(SHOP)).toBe(false); // the sync, a webhook, the scheduler
    expect(await asPersonEdit("user-1", async () => may(SHOP))).toBe(true);
    // the scope ends with the edit
    expect(may(SHOP)).toBe(false);

    const calls: string[] = [];
    const inner = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      return new Response("{}");
    }) as typeof fetch;
    const guarded = guardShopifyWrites(inner, may);
    const update = { method: "POST", body: body("mutation u { customerUpdate(input: {}) { userErrors { message } } }") };
    await expect(guarded(GQL, update)).rejects.toBeInstanceOf(ShopifyReadOnlyError);
    await asPersonEdit("user-1", () => guarded(GQL, update));
    expect(calls).toHaveLength(1);
  });

  it("an emergency stop blocks even people's edits", async () => {
    const may = mayWrite({ SHOPIFY_READ_ONLY_SHOPS: SHOP } as NodeJS.ProcessEnv);
    expect(await asPersonEdit("user-1", async () => may(SHOP))).toBe(false);
    expect(await asPersonEdit("user-1", async () => may("other.myshopify.com"))).toBe(true);
  });
});
