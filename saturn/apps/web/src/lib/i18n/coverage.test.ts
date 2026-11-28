import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { translate } from "./index";

/**
 * Every key the UI asks for must exist in Arabic and English. A missing key
 * renders as the raw key (e.g. "tracking.title") — that shipped on the public
 * tracking page once; this test keeps it from happening again.
 */
const SRC = join(__dirname, "../..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function usedKeys(): Map<string, string[]> {
  const keys = new Map<string, string[]>();
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\bt\(\s*["'`]([a-zA-Z][\w-]*(?:\.[\w-]+)+)["'`]/g)) {
      const key = match[1]!;
      keys.set(key, [...(keys.get(key) ?? []), relative(SRC, file)]);
    }
  }
  return keys;
}

describe("i18n coverage", () => {
  const keys = usedKeys();

  it("finds the keys the UI uses", () => {
    expect(keys.size).toBeGreaterThan(200);
  });

  for (const locale of ["ar", "en"] as const) {
    it(`every used key has a ${locale} translation`, () => {
      const missing = [...keys.entries()]
        .filter(([key]) => translate(locale, key) === key)
        .map(([key, files]) => `${key}  (${[...new Set(files)].join(", ")})`);
      expect(missing).toEqual([]);
    });
  }
});
