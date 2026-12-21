import { describe, expect, it } from "vitest";

import {
  LEGACY_TOKEN_PATTERN,
  ShopifyAdminAuthError,
  fetchShopName,
  requestClientCredentialsToken,
  verifyLegacyToken,
} from "../src/contexts/integration/integrations/shopify/admin-auth";

const SHOP = "my-store.myshopify.com";

function fetchResponding(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { impl, calls };
}

describe("requestClientCredentialsToken", () => {
  it("posts the form-encoded grant to Shopify's token endpoint and reads the response", async () => {
    const { impl, calls } = fetchResponding(200, {
      access_token: "at_1",
      scope: "read_products read_orders",
      expires_in: 86399,
    });

    const result = await requestClientCredentialsToken(
      { shop: SHOP, clientId: "cid", clientSecret: "cs" },
      impl,
    );

    expect(result).toEqual({
      accessToken: "at_1",
      scopes: "read_products read_orders",
      expiresIn: 86399,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://${SHOP}/admin/oauth/access_token`);
    expect(calls[0]!.init.method).toBe("POST");
    const body = String(calls[0]!.init.body);
    expect(body).toBe(
      "grant_type=client_credentials&client_id=cid&client_secret=cs",
    );
    expect(calls[0]!.init.headers).toMatchObject({
      "content-type": "application/x-www-form-urlencoded",
    });
  });

  it("refuses bad credentials with the upstream status", async () => {
    const { impl } = fetchResponding(400, {
      error: "invalid_client",
      error_description: "Client secret was incorrect.",
    });

    await expect(
      requestClientCredentialsToken(
        { shop: SHOP, clientId: "cid", clientSecret: "wrong" },
        impl,
      ),
    ).rejects.toMatchObject({
      name: "ShopifyAdminAuthError",
      statusCode: 422,
      code: "shopify-admin-auth",
    });
  });

  it("reports an unreachable Shopify as an auth error too", async () => {
    const impl = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;

    await expect(
      requestClientCredentialsToken(
        { shop: SHOP, clientId: "cid", clientSecret: "cs" },
        impl,
      ),
    ).rejects.toBeInstanceOf(ShopifyAdminAuthError);
  });
});

describe("verifyLegacyToken / fetchShopName", () => {
  it("probes the GraphQL Admin API and returns the shop's name and currency", async () => {
    const { impl, calls } = fetchResponding(200, {
      data: { shop: { name: "My Store", currencyCode: "USD" } },
    });

    const info = await verifyLegacyToken(
      { shop: SHOP, token: "shpat_x" },
      impl,
    );

    expect(info).toEqual({ name: "My Store", currency: "USD" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain(`/admin/api/`);
    expect(calls[0]!.url).toContain(`/graphql.json`);
    expect(calls[0]!.init.headers).toMatchObject({
      "X-Shopify-Access-Token": "shpat_x",
      "content-type": "application/json",
    });
    expect(String(calls[0]!.init.body)).toContain("shop { name currencyCode }");
  });

  it("refuses a token Shopify rejects", async () => {
    const { impl } = fetchResponding(401, { errors: "unauthorized" });

    await expect(
      verifyLegacyToken({ shop: SHOP, token: "shpat_x" }, impl),
    ).rejects.toBeInstanceOf(ShopifyAdminAuthError);
  });

  it("exposes the shop-name probe on its own", async () => {
    const { impl } = fetchResponding(200, {
      data: { shop: { name: "Direct Probe" } },
    });

    expect(await fetchShopName(SHOP, "tok", impl)).toBe("Direct Probe");
  });
});

describe("LEGACY_TOKEN_PATTERN", () => {
  it("accepts shpat_ plus 32 hex characters", () => {
    expect(LEGACY_TOKEN_PATTERN.test(`shpat_${"a1b2".repeat(8)}`)).toBe(true);
  });
  it("accepts shpua_ plus 32 hex characters", () => {
    expect(LEGACY_TOKEN_PATTERN.test(`shpua_${"a1b2".repeat(8)}`)).toBe(true);
  });
  it("rejects other prefixes, short tokens and non-hex", () => {
    expect(LEGACY_TOKEN_PATTERN.test(`shpxx_${"a".repeat(32)}`)).toBe(false);
    expect(LEGACY_TOKEN_PATTERN.test(`shpat_${"g".repeat(32)}`)).toBe(false);
    expect(LEGACY_TOKEN_PATTERN.test(`shpat_${"a".repeat(31)}`)).toBe(false);
    expect(LEGACY_TOKEN_PATTERN.test(`https://${SHOP}`)).toBe(false);
    expect(LEGACY_TOKEN_PATTERN.test("")).toBe(false);
  });
});
