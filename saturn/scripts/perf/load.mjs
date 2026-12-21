#!/usr/bin/env node
/**
 * Repeatable load check (roadmap X-02, docs/perf.md). No dependencies.
 *
 *   SATURN_URL=http://localhost:3001 SATURN_API_KEY=ohk_... \
 *   node scripts/perf/load.mjs --seconds 60 --list-rps 20 --orders-per-min 50
 *
 * Each scenario runs on its own timer, so slow responses in one scenario do
 * not reduce the request rate of another. Exits 1 when any scenario misses
 * its p95 budget or has errors, so it can gate a release.
 */

import { performance } from "node:perf_hooks";

import { demoPhone } from "../demo-data/phones.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), all[i + 1]]);
    return acc;
  }, []),
);

const BASE = process.env.SATURN_URL ?? "http://localhost:3001";
const KEY = process.env.SATURN_API_KEY;
if (!KEY) {
  console.error("SATURN_API_KEY is required");
  process.exit(2);
}
const SECONDS = Number(args.seconds ?? 60);
const LIST_RPS = Number(args["list-rps"] ?? 20);
const ORDERS_PER_MIN = Number(args["orders-per-min"] ?? 50);
const RUN_ID = Date.now().toString(36);

// Budgets. POST /v1/orders and webhooks come from docs/perf.md; list budget is
// new in Phase 5 and applies to every list endpoint.
const BUDGET_P95_MS = {
  "list orders": 200,
  "list orders (status)": 200,
  "list customers": 200,
  "list products": 200,
  "create order": 300,
};

const samples = new Map();
const errors = new Map();
const errorSamples = new Map();
let inFlight = 0;

function record(name, ms, ok, detail) {
  if (!samples.has(name)) samples.set(name, []);
  samples.get(name).push(ms);
  if (!ok) {
    errors.set(name, (errors.get(name) ?? 0) + 1);
    if (!errorSamples.has(name)) errorSamples.set(name, detail);
  }
}

async function call(name, method, path, body, headers = {}) {
  const started = performance.now();
  inFlight++;
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${KEY}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    record(name, performance.now() - started, res.status < 400, `HTTP ${res.status} ${text.slice(0, 160)}`);
  } catch (error) {
    record(name, performance.now() - started, false, `network: ${String(error?.cause?.code ?? error?.message ?? error)}`);
  } finally {
    inFlight--;
  }
}

function every(rps, fn) {
  if (!(rps > 0)) return () => {};
  const interval = 1000 / rps;
  let stopped = false;
  (async () => {
    while (!stopped) {
      const t0 = performance.now();
      fn();
      const wait = interval - (performance.now() - t0);
      await new Promise((r) => setTimeout(r, Math.max(0, wait)));
    }
  })();
  return () => (stopped = true);
}

let orderSeq = 0;
// Demo numbers only (`010 0000 NNNN`), never ones that could be a real person's.
const randomPhone = () => demoPhone(Math.floor(Math.random() * 10_000));
const timers = [
  every(LIST_RPS, () => call("list orders", "GET", "/v1/orders?limit=50")),
  every(LIST_RPS, () =>
    call("list orders (status)", "GET", "/v1/orders?limit=50&status=pending"),
  ),
  every(LIST_RPS, () => call("list customers", "GET", "/v1/customers?limit=50")),
  every(LIST_RPS, () => call("list products", "GET", "/v1/products?limit=50")),
  every(ORDERS_PER_MIN / 60, () => {
    orderSeq++;
    const key = `load-${RUN_ID}-${orderSeq}`;
    call(
      "create order",
      "POST",
      "/v1/orders",
      {
        channel: "manual",
        externalOrderId: key,
        customer: { phone: randomPhone(), fullName: `Load ${orderSeq}` },
        address: { line1: "1 Load St", city: "Cairo", governorate: "Cairo" },
        payment: { method: "cod" },
        lines: [{ sku: "SKU-Product 1", quantity: 1, unitPriceMinor: 12500 }],
      },
      { "idempotency-key": key },
    );
  }),
];

await new Promise((r) => setTimeout(r, SECONDS * 1000));
timers.forEach((stop) => stop());
// Let in-flight requests finish before reporting.
const drainUntil = performance.now() + 15_000;
while (inFlight > 0 && performance.now() < drainUntil) {
  await new Promise((r) => setTimeout(r, 100));
}

function pct(sorted, p) {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

let failed = false;
console.log(`\nrun ${RUN_ID}: ${SECONDS}s, ${BASE}`);
console.log("scenario".padEnd(24), "count", "errors", "p50", "p95", "p99", "budget", "pass");
for (const [name, list] of samples) {
  const sorted = [...list].sort((a, b) => a - b);
  const p95 = pct(sorted, 95);
  const budget = BUDGET_P95_MS[name];
  const errCount = errors.get(name) ?? 0;
  const pass = (budget === undefined || p95 <= budget) && errCount === 0;
  if (!pass) failed = true;
  console.log(
    name.padEnd(24),
    String(list.length).padStart(5),
    String(errCount).padStart(6),
    `${pct(sorted, 50).toFixed(1)}ms`.padStart(8),
    `${p95.toFixed(1)}ms`.padStart(8),
    `${pct(sorted, 99).toFixed(1)}ms`.padStart(8),
    `${budget ?? "-"}ms`.padStart(7),
    pass ? "yes" : "NO",
  );
}
for (const [name, detail] of errorSamples) {
  console.log(`first error (${name}): ${detail}`);
}
process.exit(failed ? 1 : 0);
