/** Writes tokens.css and the generated colour docs from src/design-system. */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateAudit, generateCss, generateReference } from "../src/design-system/generate";

const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));
writeFileSync(at("../src/styles/tokens.css"), generateCss());
writeFileSync(at("../../../docs/design/COLOR_TOKEN_REFERENCE.md"), generateReference());
writeFileSync(at("../../../docs/design/COLOR_ACCESSIBILITY_AUDIT.md"), generateAudit());
console.log("colour tokens written");
