// Writes .br and .gz next to each compressible file in dist/assets, so the
// API's web-console handler can send them without compressing per request.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const dir = fileURLToPath(new URL("../dist/assets/", import.meta.url));
const COMPRESSIBLE = /\.(js|css|svg|json|txt|html)$/;
let saved = 0;
for (const name of await readdir(dir)) {
  if (!COMPRESSIBLE.test(name)) continue;
  const path = join(dir, name);
  const body = await readFile(path);
  if (body.length < 1024) continue;
  const br = brotliCompressSync(body, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: body.length },
  });
  await writeFile(`${path}.br`, br);
  await writeFile(`${path}.gz`, gzipSync(body, { level: 9 }));
  saved += body.length - br.length;
}
console.log(`precompressed assets (brotli saves ${(saved / 1024).toFixed(0)} KB)`);
