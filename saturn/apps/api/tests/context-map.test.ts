import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { CONTEXT_MAP, INFRASTRUCTURE_MODULES, type ContextName } from "../src/contexts/context-map";

const SRC = new URL("../src", import.meta.url).pathname;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.ts$/.test(name) && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** "contexts/sales", "infrastructure", "root" (composition root: app.ts, wiring.ts, operations/). */
function layerOf(file: string): string {
  const rel = relative(SRC, file);
  const m = /^(contexts\/[^/]+|infrastructure)\//.exec(rel);
  return m ? m[1]! : "root";
}

function relativeImports(file: string): string[] {
  const src = readFileSync(file, "utf8");
  const specs = [...src.matchAll(/\bfrom\s+["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']\s*\)/g)].map(
    (m) => (m[1] ?? m[2])!,
  );
  return specs.map((s) => normalize(join(dirname(file), s)));
}

const contexts = Object.keys(CONTEXT_MAP) as ContextName[];

describe("bounded context map", () => {
  it("lists every module folder under contexts/ in exactly one context, and nothing else", () => {
    const onDisk = new Set<string>();
    for (const ctx of readdirSync(join(SRC, "contexts"))) {
      const dir = join(SRC, "contexts", ctx);
      if (!statSync(dir).isDirectory()) continue;
      for (const mod of readdirSync(dir)) {
        if (statSync(join(dir, mod)).isDirectory()) onDisk.add(`${ctx}/${mod}`);
      }
    }
    const declared = new Set(contexts.flatMap((c) => CONTEXT_MAP[c].modules.map((m) => `${c}/${m}`)));
    expect([...onDisk].filter((m) => !declared.has(m))).toEqual([]);
    expect([...declared].filter((m) => !onDisk.has(m))).toEqual([]);
    const all = contexts.flatMap((c) => CONTEXT_MAP[c].modules);
    expect(all.filter((m, i) => all.indexOf(m) !== i)).toEqual([]);
  });

  it("lists every infrastructure module", () => {
    const onDisk = readdirSync(join(SRC, "infrastructure")).filter((n) =>
      statSync(join(SRC, "infrastructure", n)).isDirectory(),
    );
    expect(onDisk.sort()).toEqual([...INFRASTRUCTURE_MODULES].sort());
  });

  it("only crosses context boundaries the map allows", () => {
    const violations: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const from = layerOf(file);
      for (const target of relativeImports(file)) {
        const to = layerOf(target);
        if (from === to || from === "root") continue;
        const rel = relative(SRC, file);
        if (to === "root") {
          violations.push(`${rel}: business code must not import the composition root (${relative(SRC, target)})`);
          continue;
        }
        if (from === "infrastructure") {
          if (to !== "contexts/platform") violations.push(`${rel}: infrastructure may only use platform ports, not ${to}`);
          continue;
        }
        if (to === "infrastructure" || to === "contexts/platform") continue;
        const source = from.slice("contexts/".length) as ContextName;
        const dest = to.slice("contexts/".length) as ContextName;
        if (!CONTEXT_MAP[source].uses.includes(dest)) {
          violations.push(`${rel}: ${source} may not use ${dest} (add it to CONTEXT_MAP.${source}.uses on purpose)`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("declares no dependency the code no longer has (keeps the map honest)", () => {
    const used = new Set<string>();
    for (const file of sourceFiles(join(SRC, "contexts"))) {
      const from = layerOf(file);
      for (const target of relativeImports(file)) {
        const to = layerOf(target);
        if (to.startsWith("contexts/") && to !== from) used.add(`${from.slice(9)}->${to.slice(9)}`);
      }
    }
    const stale = contexts.flatMap((c) => CONTEXT_MAP[c].uses.filter((u) => !used.has(`${c}->${u}`)).map((u) => `${c}->${u}`));
    expect(stale).toEqual([]);
  });
});
