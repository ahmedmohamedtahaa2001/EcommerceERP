// One-off mechanical port of ops-hub code to the Operix schema. Rewrites:
//   tenant_id                          -> organization_id
//   from|join|into|update|references tenants, public.tenants -> organizations
//   withTenant from "@ops-hub/db"      -> withOrg from apps/api/src/supabase/with-org
// Run from the repo root: node supabase/tools/port-code.mjs <dir>...
import fs from "node:fs";
import path from "node:path";

const WITH_ORG = path.resolve("ops-hub/apps/api/src/supabase/with-org.ts");
const roots = process.argv.slice(2);
let files = 0, edits = 0;

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

for (const root of roots) {
  for (const file of walk(path.resolve(root))) {
    if (file === WITH_ORG) continue;
    const before = fs.readFileSync(file, "utf8");
    let s = before;
    s = s.replace(/\btenant_id\b/g, "organization_id");
    s = s.replace(/\b(from|join|into|update|references)(\s+)(public\.)?tenants\b/gi, "$1$2$3organizations");
    if (/\bwithTenant\b/.test(s) && /from\s+"@ops-hub\/db"/.test(s)) {
      // Drop withTenant from the @ops-hub/db import (keep other names), add withOrg.
      s = s.replace(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*"@ops-hub\/db";?\n?/g, (m, typeKw, names) => {
        const kept = names.split(",").map((n) => n.trim()).filter((n) => n && n !== "withTenant");
        return kept.length ? `import ${typeKw ?? ""}{ ${kept.join(", ")} } from "@ops-hub/db";\n` : "";
      });
      let rel = path.relative(path.dirname(file), WITH_ORG).replace(/\.ts$/, "");
      if (!rel.startsWith(".")) rel = "./" + rel;
      s = `import { withOrg } from "${rel}";\n` + s;
      s = s.replace(/\bwithTenant\b/g, "withOrg");
    }
    if (s !== before) {
      fs.writeFileSync(file, s);
      files++;
      edits += (before.match(/\btenant_id\b|\bwithTenant\b|\btenants\b/g) ?? []).length;
    }
  }
}
console.log(`ported ${files} files (${edits} references)`);
