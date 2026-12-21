/**
 * Collects the images to check, as copies under a private temporary folder
 * with plain names (`img-0001.png`), so odd file names (tabs, new lines,
 * other scripts) never reach the text reader or its output.
 *
 * Staged mode copies the exact content in the Git index (what the commit will
 * contain), not the file on disk, which may have been changed or deleted
 * after `git add`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|tiff?|bmp|heic|heif|avif)$/i;
// Files never sniffed for image content (text and code).
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|jsx|json|md|mdx|sql|css|scss|html|ya?ml|toml|txt|csv|svg|lock|sh|swift|mts|cts|env|example|gitignore|gitkeep)$/i;
const SNIFF_LIMIT = 50 * 1024 * 1024;

/** True when the bytes start like a PNG, JPEG, GIF, WebP, TIFF, BMP or HEIC/AVIF image. */
export function looksLikeImage(bytes) {
  const b = bytes;
  if (b.length < 12) return false;
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  return (
    (b[0] === 0x89 && ascii(1, 4) === "PNG") ||
    (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
    ascii(0, 4) === "GIF8" ||
    (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") ||
    ascii(0, 4) === "II*\0" ||
    ascii(0, 4) === "MM\0*" ||
    ascii(0, 2) === "BM" ||
    ascii(4, 8) === "ftyp"
  );
}

function git(cwd, args, encoding = "utf8") {
  return execFileSync("git", args, { cwd, encoding, maxBuffer: 512 * 1024 * 1024 });
}

/**
 * Images staged for commit (added, copied, modified, renamed), copied from
 * the index. A file with an image name, or other non-text content that
 * starts like an image, counts as an image.
 * @returns {{ dir: string, images: { label: string, file: string }[] }}
 */
export function stagedImages(cwd = process.cwd()) {
  const names = git(cwd, ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]).split("\0").filter(Boolean);
  const dir = mkdtempSync(join(tmpdir(), "saturn-pii-"));
  const images = [];
  for (const name of names) {
    if (!IMAGE_EXT.test(name)) {
      if (TEXT_EXT.test(name)) continue;
      const size = Number(git(cwd, ["cat-file", "-s", `:${name}`]).trim());
      if (!(size > 0 && size <= SNIFF_LIMIT)) continue;
    }
    const bytes = git(cwd, ["cat-file", "blob", `:${name}`], "buffer");
    if (!IMAGE_EXT.test(name) && !looksLikeImage(bytes)) continue;
    const file = join(dir, `img-${String(images.length + 1).padStart(4, "0")}${IMAGE_EXT.test(name) ? extname(name).toLowerCase() : ".img"}`);
    writeFileSync(file, bytes);
    images.push({ label: name, file });
  }
  return { dir, images };
}

/** Given image paths, copied the same way. A missing file is an error, not a skip. */
export function givenImages(paths) {
  const dir = mkdtempSync(join(tmpdir(), "saturn-pii-"));
  const images = paths.map((p, i) => {
    const file = join(dir, `img-${String(i + 1).padStart(4, "0")}${extname(p).toLowerCase() || ".img"}`);
    writeFileSync(file, readFileSync(p));
    return { label: p, file };
  });
  return { dir, images };
}
