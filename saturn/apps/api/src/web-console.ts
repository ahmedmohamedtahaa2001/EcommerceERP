import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

import type { FastifyInstance } from "fastify";

/**
 * Serves the built web console (`apps/web/dist`) from the API, so one
 * deployment answers both the console and `/v1` on the same origin (no CORS).
 * Enabled by `WEB_DIST_DIR`; local development keeps using Vite instead.
 *
 * - an existing file is sent as is (`/assets/*` cached for a year: the names
 *   carry a content hash);
 * - any other path without a file extension gets `index.html`, so client-side
 *   routes such as `/orders/123` load on refresh;
 * - `/v1/*` and missing files keep the API's JSON 404.
 */
const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function registerWebConsole(app: FastifyInstance, dir: string): void {
  const root = resolve(dir);
  const indexPath = resolve(root, "index.html");

  // `app.route` rather than `app.get`: this serves files, not the API, so it
  // stays out of the OpenAPI route-coverage check (tests/openapi.test.ts).
  app.route({
    method: "GET",
    url: "/*",
    handler: async (request, reply) => {
      let path: string;
      try {
        path = decodeURIComponent(request.url.split("?")[0] ?? "/");
      } catch {
        return reply.callNotFound();
      }
      if (path === "/v1" || path.startsWith("/v1/")) {
        return reply.callNotFound();
      }

      const candidate = resolve(root, `.${path}`);
      if (candidate.startsWith(root + sep) && (await isFile(candidate))) {
        const type = CONTENT_TYPES[extname(candidate).toLowerCase()] ?? "application/octet-stream";
        reply.header(
          "cache-control",
          path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        );
        return reply.type(type).send(await readFile(candidate));
      }

      if (extname(path) !== "") {
        return reply.callNotFound();
      }
      reply.header("cache-control", "no-cache");
      return reply.type(CONTENT_TYPES[".html"]!).send(await readFile(indexPath));
    },
  });
}
