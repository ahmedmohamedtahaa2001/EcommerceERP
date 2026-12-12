import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/node_modules/**", "**/dist/**", "**/coverage/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  {
    // DDD: the domain model and shared kernel are pure. They hold business
    // rules and value types only: no database, HTTP, queue, file system or
    // app code (see docs/architecture/ddd.md).
    files: ["packages/domain/src/**/*.ts", "packages/shared/src/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["pg", "pg-*", "fastify", "fastify-*", "@fastify/*", "ioredis", "redis", "drizzle-orm", "drizzle-orm/*"],
              message: "Domain code must not depend on infrastructure; put it behind a port in the API.",
            },
            { group: ["node:*", "fs", "http", "https", "net", "child_process"], message: "Domain code must not touch the platform runtime." },
            { group: ["@saturn/db", "@saturn/events", "@saturn/integrations"], message: "Domain code must not depend on infrastructure packages." },
            { group: ["**/apps/**"], message: "Packages must not import application code." },
          ],
        },
      ],
    },
  },
  {
    // Fixture servers and scripts run under Node, not the browser.
    files: ["fixtures/**/*.mjs", "scripts/**/*.mjs", "apps/web/scripts/**/*.mjs", "supabase/tools/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        console: "readonly",
        setTimeout: "readonly",
        fetch: "readonly",
        window: "readonly",
        document: "readonly",
      },
    },
  },
);
