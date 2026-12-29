import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["apps/api/tests/helpers/local-database-only.ts"],
    // packages/db/tests exercise the legacy Drizzle schema (kept as-is); they
    // run only when that schema is the target: LEGACY_DB_TESTS=1.
    exclude: [
      "**/node_modules/**",
      ...(process.env.LEGACY_DB_TESTS === "1" ? [] : ["packages/db/tests/**"]),
    ],
    include: [
      "tests/**/*.test.ts",
      "apps/**/*.test.ts",
      "packages/**/*.test.ts",
    ],
  },
});
