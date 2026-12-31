import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { adminGraphqlUrl, apiVersionNotice, SHOPIFY_API_VERSION, SHOPIFY_API_VERSION_ENDS } from "../src/contexts/integration/integrations/shopify/admin-api";
import { noticeRefusedToken } from "../src/contexts/integration/integrations/shopify/admin-token";
import { stockSendPlan, surelyNotDone } from "../src/contexts/integration/integrations/shopify/pending-writes";

const SRC = join(__dirname, "../src");
const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));

describe("one Shopify API version", () => {
  it("is written in one file only", () => {
    const others = sources.filter((f) => !f.endsWith("shopify/admin-api.ts") && /admin\/api\/(\d{4}-\d{2}|\$\{)/.test(readFileSync(join(SRC, f), "utf8")));
    expect(others).toEqual([]);
    expect(adminGraphqlUrl("x.myshopify.com")).toBe(`https://x.myshopify.com/admin/api/${SHOPIFY_API_VERSION}/graphql.json`);
  });

  it("every stock mutation carries a key, which Shopify requires from 2026-04 on", () => {
    const calls = sources.flatMap((f) => readFileSync(join(SRC, f), "utf8").match(/inventory(AdjustQuantities|SetQuantities|Activate)\([^)]*\)[^{]*\{/g) ?? []);
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call).toContain("@idempotent(key: $key)");
  });

  it("warns 60 days before its end, and says so afterwards", () => {
    const end = Date.parse(SHOPIFY_API_VERSION_ENDS);
    expect(apiVersionNotice(new Date(end - 61 * 86_400_000))).toBeNull();
    expect(apiVersionNotice(new Date(end - 59 * 86_400_000))).toBe("ending");
    expect(apiVersionNotice(new Date(end + 1))).toBe("ended");
  });
});

describe("stock changes with an unclear answer", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  it("keep the key while Shopify remembers it, and ask a person after that", () => {
    expect(stockSendPlan({}, now)).toEqual({ round: 0, ask: false });
    expect(stockSendPlan({ round: 2, sent_at: ago(5) }, now)).toEqual({ round: 2, ask: false });
    expect(stockSendPlan({ round: 2, sent_at: ago(24) }, now)).toEqual({ round: 2, ask: true });
    expect(stockSendPlan({ round: 2, sent_at: ago(24), asked: true }, now)).toEqual({ round: 3, ask: false });
  });
  it("only a clear refusal counts as not done", () => {
    expect(surelyNotDone(401, [])).toBe(true);
    expect(surelyNotDone(429, [])).toBe(true);
    expect(surelyNotDone(200, ["THROTTLED"])).toBe(true);
    expect(surelyNotDone(408, [])).toBe(false);
    expect(surelyNotDone(502, [])).toBe(false);
    expect(surelyNotDone(200, [])).toBe(false);
    expect(surelyNotDone(200, ["INTERNAL_SERVER_ERROR"])).toBe(false);
  });
});

describe("a refused token", () => {
  it("is reported once per refusal, for Admin API calls only", async () => {
    const forgotten: string[] = [];
    const f = noticeRefusedToken((async (url: string) => new Response("{}", { status: url.includes("ok") ? 200 : 401 })) as unknown as typeof fetch,
      async (shop, token) => void forgotten.push(`${shop}:${token}`));
    const init = { headers: { "X-Shopify-Access-Token": "t1" } };
    await f(adminGraphqlUrl("ok.myshopify.com"), init);
    await f("https://bad.myshopify.com/admin/oauth/access_token", init);
    expect((await f(adminGraphqlUrl("bad.myshopify.com"), init)).status).toBe(401);
    expect(forgotten).toEqual(["bad.myshopify.com:t1"]);
  });
});
