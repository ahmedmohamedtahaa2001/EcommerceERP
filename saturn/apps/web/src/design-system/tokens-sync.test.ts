// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateAudit, generateCss, generateReference } from "./generate";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const hint = "stale: run `pnpm --filter @saturn/web tokens`";

describe("generated colour files match the TypeScript source", () => {
  it("src/styles/tokens.css", () => expect(read("../styles/tokens.css"), hint).toBe(generateCss()));
  it("docs/design/COLOR_TOKEN_REFERENCE.md", () =>
    expect(read("../../../../docs/design/COLOR_TOKEN_REFERENCE.md"), hint).toBe(generateReference()));
  it("docs/design/COLOR_ACCESSIBILITY_AUDIT.md", () =>
    expect(read("../../../../docs/design/COLOR_ACCESSIBILITY_AUDIT.md"), hint).toBe(generateAudit()));
});
