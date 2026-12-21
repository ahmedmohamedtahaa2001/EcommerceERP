import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = new URL("../src", import.meta.url).pathname;

function collectSources(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) collectSources(path, files);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(path);
  }
  return files;
}

/**
 * On Supabase the request role `ops_app` has no USAGE on the `auth` schema,
 * so SQL the API sends must not name it (`auth.uid()`, `auth.jwt()`): the
 * query fails with 42501 and the route answers 403. Local and CI databases
 * ship a stand-in `auth` schema, so only production shows it (the Integration
 * Health overview returned 403 to every owner this way). Use
 * `app_session_user()` instead; policies stored in migrations are fine.
 */
describe("API SQL never names the auth schema", () => {
  it("has no auth.<fn>() call in any source file", () => {
    const offenders = collectSources(SRC_DIR).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ line, n: i + 1 }))
        .filter(({ line }) => /\bauth\.(uid|jwt|role|email)\s*\(/.test(line))
        .map(({ n }) => `${relative(SRC_DIR, file)}:${n}`),
    );
    expect(offenders).toEqual([]);
  });
});
