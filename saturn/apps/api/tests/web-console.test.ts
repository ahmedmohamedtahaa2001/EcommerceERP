import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, brotliCompressSync } from "node:zlib";

import Fastify from "fastify";
import { describe, expect, it } from "vitest";

import { registerWebConsole } from "../src/web-console";

async function distWithAsset() {
  const dir = await mkdtemp(join(tmpdir(), "saturn-web-"));
  await mkdir(join(dir, "assets"));
  const js = "console.log('saturn');".repeat(100);
  await writeFile(join(dir, "index.html"), "<!doctype html>");
  await writeFile(join(dir, "assets", "app-abc.js"), js);
  await writeFile(join(dir, "assets", "app-abc.js.br"), brotliCompressSync(js));
  await writeFile(join(dir, "assets", "app-abc.js.gz"), gzipSync(js));
  await writeFile(join(dir, "assets", "plain-abc.js"), js);
  const app = Fastify();
  registerWebConsole(app, dir);
  return { app, js };
}

describe("web console: precompressed assets", () => {
  it("sends brotli, then gzip, then the plain file by what the browser accepts", async () => {
    const { app } = await distWithAsset();
    const br = await app.inject({ url: "/assets/app-abc.js", headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(br.headers["content-encoding"]).toBe("br");
    expect(br.headers.vary).toBe("accept-encoding");
    expect(br.headers["cache-control"]).toContain("immutable");

    const gz = await app.inject({ url: "/assets/app-abc.js", headers: { "accept-encoding": "gzip" } });
    expect(gz.headers["content-encoding"]).toBe("gzip");

    const plain = await app.inject({ url: "/assets/app-abc.js", headers: { "accept-encoding": "identity" } });
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.headers["content-type"]).toContain("text/javascript");
  });

  it("sends the plain file when no compressed copy exists", async () => {
    const { app, js } = await distWithAsset();
    const res = await app.inject({ url: "/assets/plain-abc.js", headers: { "accept-encoding": "br" } });
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.body).toBe(js);
  });
});
