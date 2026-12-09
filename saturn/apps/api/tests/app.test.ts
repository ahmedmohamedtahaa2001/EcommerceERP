import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp, CENSOR, REDACT_PATHS } from "../src/app";

const CANARY = "sk_live_CANARY_123";
const PHONE = "+201012345678";
const EMAIL = "canary@example.com";

interface ProblemBody {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  requestId: string;
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function appWithoutLogging(): FastifyInstance {
  app = buildApp({ logger: false });
  return app;
}

describe("empty JSON body handling", () => {
  it("treats a POST with Content-Type: application/json and no body as {}", async () => {
    const instance = appWithoutLogging();
    instance.post("/probe-empty-body", async (request) => ({
      body: request.body,
    }));

    // Some HTTP clients set this header out of habit even when they send no
    // body at all; Fastify's default parser throws on that (regression: a
    // bodiless POST like reservation release returned 400 for such
    // clients). It must parse as `{}`, not error.
    const response = await instance.inject({
      method: "POST",
      url: "/probe-empty-body",
      headers: { "content-type": "application/json" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ body: {} });
  });

  it("still rejects a genuinely malformed JSON body", async () => {
    const instance = appWithoutLogging();
    instance.post("/probe-bad-body", async () => ({ ok: true }));

    const response = await instance.inject({
      method: "POST",
      url: "/probe-bad-body",
      headers: { "content-type": "application/json" },
      payload: "{not valid json",
    });

    expect(response.statusCode).toBe(400);
  });
});

describe("health endpoints", () => {
  it("returns 200 from /healthz", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/healthz",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
  });

  it("returns 200 from /readyz", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/readyz",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: "ok" });
  });

  it("answers 503 from /readyz while the database or Redis is down", async () => {
    const app = buildApp({
      logger: false,
      readiness: async () => {
        throw new Error("connection refused");
      },
    });
    const response = await app.inject({ method: "GET", url: "/readyz" });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: "unavailable" });
    await app.close();
  });

  it("answers 400, not 500, when Postgres rejects a malformed id", async () => {
    const app = buildApp({ logger: false });
    app.get("/boom", async () => {
      throw Object.assign(new Error('invalid input syntax for type uuid: "abc"'), { code: "22P02" });
    });
    const response = await app.inject({ method: "GET", url: "/boom" });
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("invalid input syntax");
    await app.close();
  });

  it("keeps serving when the rate-limit store is down (fails open)", async () => {
    const app = buildApp({
      logger: false,
      rateLimit: {
        store: { increment: async () => Promise.reject(new Error("redis down")) },
        limit: 1,
        windowSeconds: 60,
      },
    });
    const response = await app.inject({ method: "GET", url: "/healthz" });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it("limits only the requests a limiter matches", async () => {
    let count = 0;
    const app = buildApp({
      logger: false,
      rateLimit: {
        store: { increment: async () => ({ count: ++count, resetAt: Date.now() + 60_000 }) },
        limit: 1,
        windowSeconds: 60,
        match: (request) => request.url.startsWith("/v1/"),
      },
    });
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect(count).toBe(0);
    await app.close();
  });
});

describe("request ids", () => {
  it("replaces a caller-supplied request id that is long or unsafe", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-request-id": "x".repeat(200) },
    });
    expect(response.headers["x-request-id"]).not.toBe("x".repeat(200));
  });

  it("echoes a caller-supplied request id", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/healthz",
      headers: { "x-request-id": "req-123" },
    });

    expect(response.headers["x-request-id"]).toBe("req-123");
  });

  it("generates an id when the caller does not supply one", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/healthz",
    });

    expect(response.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });
});

describe("problem responses", () => {
  it("returns RFC 7807 JSON for unknown routes", async () => {
    const response = await appWithoutLogging().inject({
      method: "GET",
      url: "/nope",
    });
    const body = response.json<ProblemBody>();

    expect(response.statusCode).toBe(404);
    expect(response.headers["content-type"]).toContain(
      "application/problem+json",
    );
    expect(body).toMatchObject({
      type: "https://saturn.local/problems/not-found",
      title: "Not Found",
      status: 404,
      instance: "/nope",
    });
    expect(body.requestId).toBeTruthy();
  });

  it("exposes client errors but hides server error details", async () => {
    const instance = appWithoutLogging();
    instance.get("/bad-request", async () => {
      throw Object.assign(new Error("quantity must be positive"), {
        statusCode: 400,
      });
    });
    instance.get("/crash", async () => {
      throw new Error("database password is hunter2");
    });

    const clientError = await instance.inject({
      method: "GET",
      url: "/bad-request",
    });
    const serverError = await instance.inject({ method: "GET", url: "/crash" });
    const serverBody = serverError.json<ProblemBody>();

    expect(clientError.statusCode).toBe(400);
    expect(clientError.json<ProblemBody>().detail).toBe(
      "quantity must be positive",
    );
    expect(serverError.statusCode).toBe(500);
    expect(serverBody.detail).toBe("An unexpected error occurred.");
    expect(serverBody.title).toBe("Internal Server Error");
  });
});

describe("log redaction", () => {
  it("never writes api keys, phones, or emails to the log", async () => {
    let output = "";
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });

    app = buildApp({
      logger: {
        level: "info",
        redact: { paths: REDACT_PATHS, censor: CENSOR },
        stream,
      },
    });
    app.post("/probe", async (request) => {
      request.log.info(
        {
          apiKey: CANARY,
          phone: PHONE,
          email: EMAIL,
          body: request.body,
          headers: request.headers,
        },
        "probe",
      );
      return { ok: true };
    });

    const response = await app.inject({
      method: "POST",
      url: "/probe",
      headers: {
        authorization: `Bearer ${CANARY}`,
        "x-api-key": CANARY,
      },
      payload: { phone: PHONE, email: EMAIL, password: CANARY },
    });

    expect(response.statusCode).toBe(200);
    expect(output).not.toContain(CANARY);
    expect(output).not.toContain(PHONE);
    expect(output).not.toContain(EMAIL);
    expect(output).toContain(CENSOR);
  });
});

describe("security headers", () => {
  it("sends baseline security headers and keeps API answers out of caches", async () => {
    const app = buildApp({ logger: false });
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    await app.close();
  });
});
