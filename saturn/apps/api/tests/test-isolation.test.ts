import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Integration test files run at the same time on one database. A business id
 * used by two files lets one file delete the other's business mid-test.
 */
describe("integration test files do not share a business", () => {
  it("every fixed id constant belongs to one integration test file", () => {
    const dir = new URL(".", import.meta.url).pathname;
    const owners = new Map<string, Set<string>>();
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".integration.test.ts"))) {
      const text = readFileSync(`${dir}/${file}`, "utf8");
      for (const m of text.matchAll(/\bconst \w+\s*=\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g)) {
        owners.set(m[1]!, (owners.get(m[1]!) ?? new Set()).add(file));
      }
    }
    expect(owners.size).toBeGreaterThan(20);
    const shared = [...owners].filter(([, files]) => files.size > 1).map(([id, files]) => `${id}: ${[...files].join(", ")}`);
    expect(shared).toEqual([]);
  });
});
