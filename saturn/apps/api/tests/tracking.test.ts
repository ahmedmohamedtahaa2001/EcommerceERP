import type { Pool } from "pg";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import { registerTrackingRoutes } from "../src/contexts/fulfillment/tracking/routes";

function appWith(rows: unknown[]) {
  const query = vi.fn(async (_sql: string, _params: unknown[]) => ({ rows }));
  const app = Fastify();
  registerTrackingRoutes(app, { pool: { query } as unknown as Pool });
  return { app, query };
}

describe("public order tracking", () => {
  it("matches the order number and the customer's phone together", async () => {
    const { app, query } = appWith([{ status: "shipped", order_number: "#1001" }]);
    const res = await app.inject({ url: "/v1/track?order=%231001&phone=01012345678" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ orderNumber: "#1001", status: "shipped" });
    expect(query.mock.calls[0]![1]).toEqual([["#1001", "1001"], "+201012345678"]);
  });

  it("answers 404 when nothing matches", async () => {
    const { app } = appWith([]);
    const res = await app.inject({ url: "/v1/track?order=%231001&phone=01012345678" });
    expect(res.statusCode).toBe(404);
  });

  it("answers 404, not 500, for repeated or malformed parameters", async () => {
    const { app, query } = appWith([]);
    expect((await app.inject({ url: "/v1/track?order=a&order=b&phone=1&phone=2" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/v1/track?order=%231001&phone=12" })).statusCode).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });
});
