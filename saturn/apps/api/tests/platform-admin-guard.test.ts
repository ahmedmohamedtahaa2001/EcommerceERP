import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";

import { requirePlatformAdmin, type Principal } from "../src/contexts/platform/auth/context";

const asRequest = () => ({}) as FastifyRequest;
const guardFor = (principal: Principal) =>
  requirePlatformAdmin({ authenticate: async () => principal });

const user = (extra: object = {}) => ({
  id: "u1", email: "a@x.test", fullName: null, tenantId: null, role: null, ...extra,
});

describe("requirePlatformAdmin", () => {
  it("lets a platform administrator in", async () => {
    const request = asRequest();
    await guardFor({ kind: "user", user: user({ platformAdmin: true }) })(request);
    expect(request.currentUser?.platformAdmin).toBe(true);
  });

  it("refuses a business owner", async () => {
    await expect(
      guardFor({ kind: "user", user: user({ tenantId: "t1", role: "owner" }) })(asRequest()),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("refuses any API key, whatever its scopes", async () => {
    const apiKey = { id: "k1", tenantId: "t1", scopes: ["settings:write", "users:write"] } as never;
    await expect(guardFor({ kind: "apiKey", apiKey })(asRequest())).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
