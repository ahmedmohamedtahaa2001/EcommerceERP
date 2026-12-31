import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { normalizePhone } from "@saturn/shared";

import { demoPhone } from "../scripts/demo-data/phones.mjs";
import { findPhoneLikeText, maskPhone, parseOcrOutput, verdict } from "../scripts/screenshot-pii/detect.mjs";
import { looksLikeImage, stagedImages } from "../scripts/screenshot-pii/images.mjs";

// Made-up numbers in real formats (patterned, not taken from any screenshot).
const REAL_FORMAT = [
  "01123456780", "+201223344556", "+20 15 5566 7788", "0020-106-123-4567", "010 9876 5432", "201123456780",
  "+20 011 2345 6789", "(011) 2345 6789", "+20 (11) 2345 6789", "011  2345  6789", "011/2345/6789", "011.23.45.67.89",
  "٠١٢٣٤٥٦٧٨٩٠", "٠١١ ٢٣٤٥ ٦٧٨٩", "+٢٠١١٢٣٤٥٦٧٨٩", "۰۱۱۲۳۴۵۶۷۸۹", "011\u00a02345\u00a06789",
];

describe("screenshot phone check: detection", () => {
  it.each(REAL_FORMAT)("flags %s", (text) => {
    expect(findPhoneLikeText(`Customer | ${text} | Cairo`)).toHaveLength(1);
  });

  it("allows demo numbers and the field placeholder", () => {
    const text = [demoPhone(1), "+20 10 0000 0042", "+201000009999", "(010) 0000 0007", "01012345678", "+201012345678"].join(" | ");
    expect(findPhoneLikeText(text)).toEqual([]);
  });

  it("ignores money, dates, order numbers, SKUs, ids and other digit runs", () => {
    const text = [
      "E£270,280.00", "E£41,440.00", "#1148", "OP-10001", "19/12 at 12:06 AM", "2026-12-20", "20/11/2026 12:30",
      "a0961dc4-d257-43ed-babd-2c05631d7623", "OCT-XL", "Run ID 20261220173035", "01999999999",
      "12345678901", "Page 1 of 101234567890", "1012345678901", "(12) 45", "1,240 orders · 15 / 1100",
    ].join(" | ");
    expect(findPhoneLikeText(text)).toEqual([]);
  });

  it("demo numbers are valid app phone numbers, so seeds keep working", () => {
    for (const n of [0, 1, 90, 9999, 12345]) expect(normalizePhone(demoPhone(n))).toMatch(/^\+20100000\d{4}$/);
  });

  it("masks what it reports", () => {
    expect(maskPhone("1123456780")).toBe("+20 11 •••• •780");
  });
});

describe("screenshot phone check: fails closed", () => {
  const images = [
    { label: "ok.png", file: "/t/img-0001.png" },
    { label: "phone.png", file: "/t/img-0002.png" },
    { label: "corrupt.png", file: "/t/img-0003.png" },
    { label: "missing.png", file: "/t/img-0004.png" },
  ];
  const out = ["OK\t/t/img-0001.png\tOrders | #1148", "OK\t/t/img-0002.png\tMona | 01123456780", "ERR\t/t/img-0003.png\tnot a readable image"].join("\n");

  it("blocks unreadable images and images with no result, and flags phones", () => {
    const v = verdict(images, parseOcrOutput(out));
    expect(v.pass).toBe(false);
    expect(v.flagged.map((f) => f.label)).toEqual(["phone.png"]);
    expect(v.unreadable.map((u) => u.label)).toEqual(["corrupt.png", "missing.png"]);
  });

  it("passes only when every image was read and none shows a phone", () => {
    expect(verdict(images.slice(0, 1), parseOcrOutput(out)).pass).toBe(true);
    expect(verdict(images.slice(0, 1), new Map()).pass).toBe(false);
  });
});

describe("screenshot phone check: staged content", () => {
  const repo = mkdtempSync(join(tmpdir(), "pii-test-"));
  // A git hook hands its own GIT_DIR to the tests: without this they write into the real repository.
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) vi.stubEnv(name, undefined);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  const png = (tag: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`fake-${tag}`)]);
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it("copies what the index holds, not the file on disk, under plain names", () => {
    writeFileSync(join(repo, "shot.png"), png("staged"));
    writeFileSync(join(repo, "tab\tname.png"), png("tab"));
    writeFileSync(join(repo, "gone.png"), png("gone"));
    writeFileSync(join(repo, "renamed.dat"), png("sniffed"));
    writeFileSync(join(repo, "notes.md"), "text");
    git("add", "-A");
    writeFileSync(join(repo, "shot.png"), png("changed-after-add"));
    unlinkSync(join(repo, "gone.png"));

    const { dir, images } = stagedImages(repo);
    try {
      const byLabel = Object.fromEntries(images.map((i) => [i.label, readFileSync(i.file).toString("latin1")]));
      expect(Object.keys(byLabel).sort()).toEqual(["gone.png", "renamed.dat", "shot.png", "tab\tname.png"]);
      expect(byLabel["shot.png"]).toContain("fake-staged");
      expect(byLabel["gone.png"]).toContain("fake-gone");
      for (const i of images) expect(i.file).toMatch(/img-\d{4}\.(png|img)$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("recognises image content by its first bytes", () => {
    expect(looksLikeImage(png("x"))).toBe(true);
    expect(looksLikeImage(Buffer.from("just some text here"))).toBe(false);
  });
});
