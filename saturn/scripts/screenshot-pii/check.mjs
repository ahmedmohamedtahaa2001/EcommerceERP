#!/usr/bin/env node
/**
 * Refuses screenshots that show phone numbers (see `detect.mjs`).
 *
 *   node scripts/screenshot-pii/check.mjs --staged     images in the Git index (the pre-commit hook)
 *   node scripts/screenshot-pii/check.mjs a.png b.png  given images
 *
 * Staged mode checks the exact content the commit will contain. Text is read
 * on this machine only: Apple Vision on macOS (a small helper compiled once
 * with `swiftc`), else the `tesseract` command if installed (English digits
 * only). It fails closed: no text reader, an unreadable or corrupt image, or
 * a reader error all block the commit.
 *
 * Limits: names, emails and addresses without a phone number are not
 * detected. `git commit --no-verify`, uploads on the GitHub website and CI do
 * not run this hook.
 *
 * To commit images you have checked by eye anyway (explicit, printed):
 *   SCREENSHOT_PII_REVIEWED=1 git commit …
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseOcrOutput, verdict } from "./detect.mjs";
import { givenImages, stagedImages } from "./images.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// File names with control characters (tab, new line) are printed escaped.
const show = (label) => ([...label].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ? JSON.stringify(label) : label);

/** Path of the compiled Vision helper, rebuilt when the source changes. */
function visionHelper() {
  if (process.platform !== "darwin") return null;
  const source = join(here, "ocr.swift");
  const hash = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 12);
  const dir = join(tmpdir(), "saturn-screenshot-pii");
  const bin = join(dir, `ocr-${hash}`);
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const r = spawnSync("swiftc", ["-O", source, "-o", bin], { encoding: "utf8" });
  return r.status === 0 ? bin : null;
}

/** @returns {Map<string, {ok: boolean, text: string}> | null} null when no text reader exists */
function readText(files) {
  const helper = visionHelper();
  if (helper) {
    const r = spawnSync(helper, files, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    // A crashed helper leaves images without a result: they count as unreadable.
    return parseOcrOutput(r.stdout ?? "");
  }
  if (spawnSync("tesseract", ["--version"], { encoding: "utf8" }).status === 0) {
    const results = new Map();
    for (const f of files) {
      const r = spawnSync("tesseract", [f, "stdout", "-l", "eng"], { encoding: "utf8" });
      results.set(f, r.status === 0 ? { ok: true, text: r.stdout ?? "" } : { ok: false, text: (r.stderr ?? "tesseract failed").trim().slice(0, 200) });
    }
    return results;
  }
  return null;
}

/** @returns {number} exit code */
function check(images) {
  if (images.length === 0) return 0;
  if (process.env.SCREENSHOT_PII_REVIEWED === "1") {
    console.warn(`screenshot-pii: NOT checked, ${images.length} image(s) let through by SCREENSHOT_PII_REVIEWED=1.`);
    return 0;
  }
  const results = readText(images.map((i) => i.file));
  if (!results) {
    console.error(
      "screenshot-pii: cannot read text from images here (needs macOS or `tesseract`).\n" +
        "Check the images by eye, then commit with SCREENSHOT_PII_REVIEWED=1.",
    );
    return 1;
  }
  const v = verdict(images, results);
  for (const u of v.unreadable) console.error(`✗ ${show(u.label)}: could not be read (${u.reason})`);
  for (const f of v.flagged) {
    console.error(`✗ ${show(f.label)}: ${f.count} phone number(s) that are not demo numbers: ${f.masked.slice(0, 5).join(", ")}${f.masked.length > 5 ? " …" : ""}`);
  }
  if (!v.pass) {
    console.error(
      `\nscreenshot-pii: blocked (${v.flagged.length} with phone numbers, ${v.unreadable.length} unreadable). Use demo data\n` +
        "(scripts/demo-data/phones.mjs: 010 0000 NNNN) or crop/blur them. After checking by eye: SCREENSHOT_PII_REVIEWED=1.",
    );
    return 1;
  }
  console.log(`screenshot-pii: ${images.length} image(s) checked, no phone numbers.`);
  return 0;
}

const args = process.argv.slice(2);
const paths = args.filter((a) => a !== "--staged").map((a) => resolve(a));
const missing = paths.filter((p) => !existsSync(p));
if (missing.length > 0) {
  console.error(`screenshot-pii: not found: ${missing.map(show).join(", ")}`);
  process.exit(1);
}
const { dir, images } = args.includes("--staged") ? stagedImages() : givenImages(paths);
let code = 1;
try {
  code = check(images);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(code);
