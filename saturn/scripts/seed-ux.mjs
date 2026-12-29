/**
 * Demo data for screenshots and UI work: 10 products with stock and 90
 * orders, created through the LOCAL API only (never production).
 *
 *   ./start.sh   (or pnpm dev:api against a local database), then
 *   node scripts/seed-ux.mjs
 *
 * Every customer is fictional and every phone number is a demo number,
 * `010 0000 NNNN` (scripts/demo-data/phones.mjs), so screenshots never show
 * a number that could be a real person's.
 *
 * Safety: the API address must be plain `http://localhost` or `127.0.0.1`,
 * redirects are refused (no request can be sent on to another host), and it
 * stops before writing anything when the organization already has orders or
 * products. A local API can still be pointed at any database, so that last
 * check is what keeps it off a real store's data.
 */
import { randomUUID } from "node:crypto";

import { demoPhone } from "./demo-data/phones.mjs";

const API = process.env.SEED_API ?? "http://localhost:3001";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(API)) throw new Error("seed-ux runs against a local API only");
let cookie = "";
let csrf = "";
let token = "";
async function call(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      "content-type": "application/json",
      cookie,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "idempotency-key": randomUUID(),
      ...(csrf ? { "x-csrf-token": csrf } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) {
    const jar = Object.fromEntries(cookie.split("; ").filter(Boolean).map((c) => c.split("=")));
    for (const s of set) { const [kv] = s.split(";"); const [k, ...v] = kv.split("="); jar[k] = v.join("="); }
    cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    const c = Object.entries(jar).find(([k]) => /csrf/i.test(k)); if (c) csrf = decodeURIComponent(c[1]);
  }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text.slice(0, 300)}`);
  return json;
}
const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = (a) => a[rnd(0, a.length - 1)];

// The local demo owner (see apps/api/src/seed-password.ts).
const login = await call("POST", "/v1/auth/login", {
  email: process.env.DEMO_EMAIL ?? "owner@saturn.local",
  password: process.env.DEMO_PASSWORD ?? "saturn-demo-password",
});
if (login.csrfToken) csrf = login.csrfToken;
if (login.token) token = login.token;

// Seed only an empty organization: any existing order or product means this
// is not a fresh local database (it could be a real store's), so stop here.
const count = (r) => (r.orders ?? r.products ?? r.items ?? r.data ?? []).length;
const existing = count(await call("GET", "/v1/orders?limit=1")) + count(await call("GET", "/v1/products?limit=1"));
if (existing > 0) throw new Error("seed-ux: this organization already has orders or products; it seeds an empty local database only");

const locs = await call("GET", "/v1/locations").catch(() => ({ items: [] }));
let loc = (locs.items ?? locs.data ?? locs)[0];
if (!loc) loc = (await call("POST", "/v1/locations", { type: "warehouse", name: "Cairo Main Warehouse", code: "CAI-MAIN", governorateCode: "C" })).location ?? null;
loc = loc?.location ?? loc;
console.log("location", loc?.id);

const catalog = [
  ["Oversized Cotton Tee", "تيشيرت قطن واسع", "Tops", 45000, ["S", "M", "L", "XL"]],
  ["Relaxed Linen Shirt", "قميص كتان مريح", "Tops", 89000, ["M", "L", "XL"]],
  ["Wide-Leg Denim", "جينز واسع", "Bottoms", 120000, ["30", "32", "34"]],
  ["Cargo Joggers", "بنطلون كارجو", "Bottoms", 95000, ["S", "M", "L"]],
  ["Heavy Hoodie", "هودي ثقيل", "Outerwear", 145000, ["M", "L", "XL"]],
  ["Puffer Jacket", "جاكيت منفوخ", "Outerwear", 260000, ["M", "L"]],
  ["Knit Beanie", "طاقية تريكو", "Accessories", 25000, ["One"]],
  ["Canvas Tote", "شنطة قماش", "Accessories", 30000, ["One"]],
  ["Ribbed Tank", "تانك مضلع", "Tops", 35000, ["S", "M", "L"]],
  ["Pleated Trousers", "بنطلون بكسرات", "Bottoms", 110000, ["30", "32", "34", "36"]],
];
const skus = [];
for (const [en, ar, cat, price, sizes] of catalog) {
  const p = await call("POST", "/v1/products", { nameEn: en, nameAr: ar, category: cat, brand: "Demo Brand", tags: [cat.toLowerCase()], status: "active" });
  const pid = p.id ?? p.product?.id;
  for (const s of sizes) {
    const sku = `${en.split(" ").map((w) => w[0]).join("").toUpperCase()}-${s}`;
    const v = await call("POST", "/v1/variants", { productId: pid, sku, priceMinor: price, currency: "EGP", attributes: { size: s } });
    const vid = v.id ?? v.variant?.id;
    skus.push({ sku, price, vid });
    if (loc?.id) {
      const qty = Math.random() < 0.15 ? rnd(0, 2) : rnd(8, 60);
      if (qty > 0) await call("POST", "/v1/inventory/movements", { variantId: vid, locationId: loc.id, bucket: "on_hand", delta: qty, reason: "Opening stock (demo)" });
    }
  }
}
console.log("variants", skus.length);

const govs = ["Cairo", "Giza", "Alexandria", "Dakahlia", "Sharqia", "Qalyubia", "Gharbia", "Minya", "Assiut", "Red Sea"];
const names = ["Mona Adel", "Omar Hassan", "Nour Khaled", "Youssef Ali", "Salma Fathy", "Karim Samir", "Hana Mostafa", "Ahmed Nabil", "Laila Tarek", "Mahmoud Reda", "Dina Sherif", "Tamer Wael"];
let made = 0;
for (let i = 0; i < 90; i++) {
  const n = rnd(1, 3);
  const lines = Array.from({ length: n }, () => { const s = pick(skus); return { sku: s.sku, quantity: rnd(1, 2), unitPriceMinor: s.price, currency: "EGP" }; });
  const daysAgo = Math.floor(Math.pow(Math.random(), 1.4) * 45);
  const placed = new Date(Date.now() - daysAgo * 864e5 - rnd(0, 86_000) * 1000).toISOString();
  const name = pick(names);
  try {
    await call("POST", "/v1/orders", {
      // One demo number per order: `010 0000 0001` … `010 0000 0090`.
      customer: { phone: demoPhone(i + 1), fullName: name },
      address: { line1: `${rnd(1, 200)} ${pick(["El Tahrir St", "Abbas El Akkad", "Gameat El Dowal", "Corniche Rd", "El Haram St"])}`, city: pick(govs), governorate: pick(govs) },
      lines,
      payment: { method: Math.random() < 0.8 ? "cod" : "prepaid" },
      channel: Math.random() < 0.85 ? "shopify" : "manual",
      channelOrderNumber: `#${1100 + i}`,
      placedAt: placed,
    });
    made++;
  } catch (e) { if (made === 0) console.error(e.message); }
}
console.log("orders", made);
