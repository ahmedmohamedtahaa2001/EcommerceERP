# Release validation plan

Date: 2026-12-29. Author: Agent 9 (Testing & Quality).
Labels: CONFIRMED (seen in code or a run), LIKELY, UNKNOWN.

**Short answer.** The newest release commit tested, `14cb405b0f`, has **one failing test**: a stale test double, not a product fault. Four test files also disturb each other through shared data. The appendix fixes both, and with it the full suite passes. The release commits already close most of the dangerous coverage gaps (Bosta paging, matching, courier cash, returns inspection). What remains: Shopify "fulfilled" through the real services, the returns routes, and any browser check. There is no preview, so pushing to `main` is production.

**Push the returns API and its screen together.** `14cb405b0f` replaces `/v1/returns/:id/disposition`; the matching screen is in the next commit, `5421da597a`.

## 1. Baseline (exact results)

Own throwaway Postgres 16 and Redis 7, a fresh database per run, 6 workers, no `.env` used, Node 24.19, pnpm 10.34.9. Release commits ran from a scratch export.

| Check | Before the merges, `32c0ee1704` (ERP-cod) | Release head `14cb405b0f` |
| --- | --- | --- |
| Lint, typecheck | pass | pass |
| Migrations, empty database | 50 applied; second run 0 | 53 applied; second run 0 |
| Upgrade from live main's files (`12933ba301`) | not run | 45, then 8 applied; schema identical to a fresh one |
| Unit tests only | 1,349 passed, 649 skipped | not run separately |
| Full `RUN_DB_TESTS=1` | 1,995 passed, 3 skipped, 0 failed (3 of 3 runs, 18 s) | **1 failed**, 2,176 passed, 3 skipped (1 run, 84 s) |
| Full, with the appendix patch | 1,996 passed, 3 skipped (3 of 3) | 2,178 passed, 3 skipped, 0 failed (2 of 2) |
| Web tests | 411 passed, 49 files | 416 passed, 50 files |
| Web build (scratch folder) | pass; one chunk over 500 kB | pass |
| Legacy Drizzle check | in sync (scratch copy) | not run |

The merge commits `8765c1b683` and `478a7e0561` had the same single failure (3 of 3 runs; 2,156 passed, 3 skipped). `5421da597a` changes the console only; with the patch on it passes lint, typecheck, 1,383 unit tests, 418 web tests and the web build. The database suite was not repeated on it. Uncommitted work was **not** tested: repeat this section on the final commit. The upgrade test used an empty database, not one with data.

Failures by kind:

| Kind | What |
| --- | --- |
| Real test failure, needs a change | `shopify-currency-push` on every merged commit |
| Test interference, depends on timing | `connections`, `currency-new-records`, `sync-stale-runs`, `integration-health-center` |
| Environment | none. The 3 skips are opt-in tests in one file |

A green full run does not clear the interference. ERP-cod was green 3 of 3 while the same files fail 100% of the time when they overlap.

## 2. Interference: root causes

| Run | Result |
| --- | --- |
| `connections` + `currency-new-records` together | **0 of 10 pass** |
| Each alone; both one after the other | 5 of 5 each |
| `sync-stale-runs` + `sync-status` + `shopify-history` + `integration-health-center` together | **0 of 20 pass** |
| `sync-stale-runs` alone | 8 of 8 |
| First pair, patched | 10 of 10 |
| Group of four, patched | 20 of 20 |
| Both, patched, on `14cb405b0f` | 10 of 10 each |

**A. One business id in two files. CONFIRMED.** `connections.integration.test.ts` and `currency-new-records.integration.test.ts` both use `...0000000c0e01`. Each `beforeAll` deletes that business and creates it again. In parallel, one deletes the other's business, users' memberships included. Seen as `tenants_pkey` duplicate, `memberships` foreign key, or 401 on every call. *Fix:* give the currency file its own id, `...0c0e03` (`...0c0e02` is taken).

**B. A sweep over every business. CONFIRMED.** `SyncService.recoverAbandonedRuns` (`sync-service.ts:536`) reads and closes *all* `running` rows. That is right in production. In tests it works in both directions:
- Rows from `shopify-history` (`...c7a1`), `sync-status` (`...e901`) and `integration-health-center` (`...ac01`) appear in its results, so "expected [] got 1".
- It closes the health center's own `running` row, so **that file fails too**. This victim was not known before. Its two later failures follow from the first: the row is inserted before the `try`, so it is never cleaned up.

A database trigger in the throwaway database recorded which rows were closed. *Fix:* `sync-stale-runs` works on a private copy of `sync_runs` in its own schema, found first through `search_path`. One file changes, and production code does not.

**C. Stale fake Shopify on the merged release. CONFIRMED.** The product-save fix now reads a linked product first. The fake answers `product: null`, so SATURN correctly refuses ("Shopify no longer has it"). The same test also checks "no price sent" by looking only for `productSet` and `inventoryItemUpdate`. Saves can now use other mutations, so a leak could pass unseen. *Fix:* the fake returns the product, any mutation counts as sent, and the test checks that `275.00` was sent.

**Same pattern elsewhere** (fixed ids in all integration files scanned; writes recorded during one full run):

| Place | State |
| --- | --- |
| Other fixed ids shared between integration files | none. `test-isolation.test.ts` keeps it so |
| `digest.integration` expects `runDue()` to be 1 for *all* businesses | safe today; breaks if another file enables a digest. Assert on its own business |
| `webhook-inbox` drains *every* business's queue | safe today; only it stores waiting rows. Count its own delivery ids |
| `connections` runs follow-ups for every business | safe today; only its business has WhatsApp |
| 15 businesses left behind after a run | harmless: a second run on the same database passed |

## 3. Safety of the test run itself

- **P1, CONFIRMED.** Tests use whatever `DATABASE_URL` holds, with no check that it is local. They delete rows and sweep all businesses. *Fix:* a Vitest `globalSetup` that stops when `RUN_DB_TESTS=1` and the host is not `localhost`/`127.0.0.1`, unless `RUN_SUPABASE_TESTS=1`.
- **P2, CONFIRMED.** With no `DATABASE_URL`, tests use port 5432: the developer's own local database.
- **P2, CONFIRMED.** `start.sh` loads `.env` and then migrates that database. Never use it for browser QA.
- **P3, CONFIRMED.** `shopify-product-review` takes about 71 s of a 74 s run. LIKELY real retry waits; inject the delay.

## 4. Coverage and gaps (at `14cb405b0f`)

| Area | Covered now | Gap | Priority |
| --- | --- | --- | --- |
| Money | COD partial, over, reversal, repeats, currencies, two people at once; the screens that read it; "no money disappears between the lines" | Same totals on dashboard, COD page and digest for an unconfirmed order | P1 |
| Shopify fulfilled, no shipment | Courier cash excludes it; one review opens and closes. The test **sets** `shipped` by SQL | `ShopifyOrderSync.applyPull` with `FULFILLED` through the real services: status, event, stock, repeat. Existing DB test covers only "cancelled after dispatch", with a stubbed `updateStatus` | **P0** |
| `ordersWithoutDelivery` | **No test.** Served at `/v1/shipping/unmatched-orders` and read by the shipping screen | Whole function; it stops at 500 rows without saying so | P1 |
| Bosta paging | Repeated page gives `partial`, never done (`32c0` asserted the opposite); an answer without a list is an error | A real second page; failure on page 2; resume | P1 |
| Matching | Tracking, reference, phone and amount, conflicts, old orders | Two businesses with the same number | P1 |
| Returns | Split, two people at once, repair, refused parcel, wrong totals | **Routes**: 401, 403 by role, audit entry, warehouse staff at another location, other business | **P0** (access) |
| Sync | Order, locks, stale runs, history, queue, product save | A late Shopify update is tested on the store only | P2 |
| RBAC | Roles, tenants, locations; no-location manager cancels an order | No-location manager on returns, shipping, money | P1 |
| Migrations | Order, second run, upgrade from live's files, one data repair | Upgrade with data: `history_done` reopened, old `inspected` returns | P1 |
| Browser | None | See section 6 | P1 |

## 5. Test plan by layer

| Layer | What must pass | Command |
| --- | --- | --- |
| Unit | Status rules, matching, paging decision, split quantities | `pnpm test` |
| Integration, API | Each new route: success, 401, 403, 409/422, audit entry | `RUN_DB_TESTS=1 pnpm test` |
| Database | Row security on new tables; constraints refuse bad quantities | same |
| Migration | Fresh; second run 0; upgrade from live's schema; both schemas equal | `pnpm db:migrate:operix` |
| Contracts, language | Every route in `openapi.ts`; Arabic and English strings | `pnpm test`, web tests |

**Financial invariants**, checked after each scenario:
1. `collected` only when same-currency cash >= due > 0.
2. Delivery status alone never changes a payment to collected.
3. A statement line is cash the courier *reports*, never a bank transfer.
4. Expected = collected + outstanding for each order, never below zero across orders.
5. Pounds and dollars are never added together.
6. The same total on dashboard, COD page, digest and report.
7. An order with no shipment is not counted as proven courier cash.

**Stock invariants:** returned = sellable + damaged + repair + rejected; only sellable raises on-hand; sending the same decision twice changes stock once.

**Tests still to add for this release**
- *Fulfilled:* a `pending` order pulled as `FULFILLED`, with and without tracking, through the real services. Run it twice: no second event, no payment change, no courier cash.
- *Returns routes:* owner, manager, warehouse staff, viewer, no login, other business; each success leaves an audit entry.
- *Bosta paging:* a real page 2; failure on page 2 keeps the place; the next run resumes.
- *Migration with data:* `history_done = true` becomes `partial`; an old `inspected` return can still be finished.
- *`ordersWithoutDelivery`:* listed without a shipment; not listed with one; more than 500 is reported.

## 6. Browser QA

CONFIRMED: no Playwright config and no `playwright` dependency. `scripts/store-demo.mjs` imports it, so it runs only where Playwright is installed separately.

**Leanest setup:** add `@playwright/test` (dev dependency), one `apps/web/e2e/playwright.config.ts` and about five specs. Installing needs the Lead's approval.
- Own Postgres and Redis on their own ports; start with a clean environment (`env -i`), never `.env`.
- The API serves the built console on one address through `WEB_DIST_DIR`, so Vite is not needed.
- Leave `SHOPIFY_WRITE_SHOPS` empty: the write guard then refuses every Shopify write. Add no Shopify or Bosta link. Set `BOSTA_SYNC_MINUTES=0`.
- `globalSetup` refuses any address that is not local, then runs `bootstrap:owner`, `scripts/seed-ux.mjs`, and creates the two managers through the API.
- Language is set with `localStorage["saturn.locale"]`.

| Dimension | Values |
| --- | --- |
| People | owner; manager with one location; manager with no location |
| Language | Arabic (`dir="rtl"`), English |
| Size | 1440x900, 390x844 |

That is 12 combinations. Run the smoke spec on all 12; run the full flows as owner (Arabic, phone) and manager (English, desktop).

| Spec | Checks |
| --- | --- |
| Smoke | Each main page opens; no console error, no 5xx, no sideways scroll, no untranslated key |
| Orders and shipping | Order without a shipment is shown honestly; the owner can act on it |
| Money | Partial COD reads the same on order, COD page and dashboard |
| Returns | Receive, inspect, split, stock result |
| Access | No-location manager gets a clear message, not an empty or broken page |

Screenshots use demo phone numbers only; the pre-commit check refuses others.

## 7. Preview

No preview was found (the brief's finding; not re-checked here). One needs:
1. A separate Railway service that does **not** deploy from `main`.
2. Its own database and Redis, never the live ones, and invented data.
3. Its own `OPERIX_SECRETS_KEY`; no live Shopify or Bosta keys; `SHOPIFY_WRITE_SHOPS` empty.
4. No email, WhatsApp or n8n targets that reach real people.
5. A visible "Preview" mark and the commit id.

**Smoke, about 10 checks:** `/healthz` and `/readyz`; commit is the expected one; migrations re-run gives 0; login as each person; orders, order page, to-ship, COD, returns open in both languages; one partial COD import; one return with a split; one refused action (403); logs free of 5xx.

Until it exists, the local browser run is the last check before production. The release report must say so plainly.

## 8. Release gates

| Gate | Must be true | Now |
| --- | --- | --- |
| G1 Code | Lint, typecheck, web tests, web build on the final commit | passes on `5421da597a`; repeat on the final commit |
| G2 Tests | Full suite green twice on fresh databases; the pair and the group of four each green 10 times | open: apply the appendix |
| G3 Migrations | Fresh, repeat, and upgrade from live's schema | passes on `14cb405b0f`, without data; the live schema itself was not read |
| G4 Money and stock | Every P0 gap in section 4 has a passing test | **not met: two P0 gaps** |
| G5 Access | Owner, manager, no-location manager, other business | open |
| G6 Browser | 12 smoke combinations and 2 full flows | not started |
| G7 Preview | Section 7 smoke passes | impossible today |
| G8 Go-live | Owner agrees; backup taken; migrations applied to live *before* the push; rollback written | owner's decision |
| G9 After | `/healthz`, first sync, and totals compared before and after, read-only | later |

A failing test is never re-run until green. Find the cause or stop.

## 9. Not checked

Live systems, CI on GitHub, `pnpm audit` (it sends the package list outside), performance under load, browser behaviour, the schema really on live (only main's files were used), and the Lead's uncommitted changes.

## Appendix: patch

Applies with `git apply` to `14cb405b0f` and `5421da597a`. Proven in a scratch copy. While this was written, the `shopify-currency-push` part already appeared as an uncommitted change in ERP-ops; the other three files still need it.

```diff
--- a/saturn/apps/api/tests/currency-new-records.integration.test.ts
+++ b/saturn/apps/api/tests/currency-new-records.integration.test.ts
@@ -15,7 +15,7 @@
  */
 const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
 const runDbTests = process.env.RUN_DB_TESTS === "1";
-const ORG = "00000000-0000-4000-8000-0000000c0e01";
+const ORG = "00000000-0000-4000-8000-0000000c0e03";
 const PASSWORD = "correct-horse-battery";
 
 describe.skipIf(!runDbTests)("new records use the business currency", () => {
--- a/saturn/apps/api/tests/sync-stale-runs.integration.test.ts
+++ b/saturn/apps/api/tests/sync-stale-runs.integration.test.ts
@@ -16,13 +16,24 @@
  */
 const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
 const runDbTests = process.env.RUN_DB_TESTS === "1";
+/**
+ * Recovery reads the running rows of EVERY business, so this file works on
+ * its own copy of `sync_runs`: other test files running at the same time
+ * neither add rows here nor have theirs closed.
+ */
+const SCHEMA = "test_stale_runs";
+const isolatedUrl = (() => {
+  const url = new URL(databaseUrl);
+  url.searchParams.set("options", `-c search_path=${SCHEMA},public`);
+  return url.toString();
+})();
 const A = "00000000-0000-4000-8000-00000000e801";
 const B = "00000000-0000-4000-8000-00000000e802";
 
 describe.skipIf(!runDbTests)("stale sync runs (DB, advisory locks)", () => {
-  const pool = new OperixPool({ connectionString: databaseUrl });
-  const lockPool = new OperixPool({ connectionString: databaseUrl, max: 4 });
-  const client = new Client({ connectionString: databaseUrl });
+  const pool = new OperixPool({ connectionString: isolatedUrl });
+  const lockPool = new OperixPool({ connectionString: isolatedUrl, max: 4 });
+  const client = new Client({ connectionString: isolatedUrl });
   const deps = (extra: object = {}) => ({
     pool,
     lockPool,
@@ -47,7 +58,7 @@
 
   /** Another server: its own connection holds the lock like a live sync does. */
   async function otherServerHoldingLock(tenant: string): Promise<Client> {
-    const other = new Client({ connectionString: databaseUrl });
+    const other = new Client({ connectionString: isolatedUrl });
     await other.connect();
     const r = await other.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [syncLockKey(tenant)]);
     expect(r.rows[0]!.ok).toBe(true);
@@ -56,6 +67,9 @@
 
   beforeAll(async () => {
     await client.connect();
+    await client.query(`drop schema if exists ${SCHEMA} cascade`);
+    await client.query(`create schema ${SCHEMA}`);
+    await client.query(`create table ${SCHEMA}.sync_runs (like public.sync_runs including all)`);
     for (const [id, slug] of [[A, "stale-a"], [B, "stale-b"]] as const) {
       await client.query("delete from sync_runs where organization_id = $1", [id]);
       await client.query("delete from organizations where id = $1", [id]);
@@ -66,8 +80,8 @@
     await client.query("delete from sync_runs where organization_id in ($1, $2)", [A, B]);
   });
   afterAll(async () => {
-    await client.query("delete from sync_runs where organization_id in ($1, $2)", [A, B]);
     await client.query("delete from organizations where id in ($1, $2)", [A, B]);
+    await client.query(`drop schema if exists ${SCHEMA} cascade`);
     await client.end();
     await pool.end();
     await lockPool.end();
--- a/saturn/apps/api/tests/shopify-currency-push.integration.test.ts
+++ b/saturn/apps/api/tests/shopify-currency-push.integration.test.ts
@@ -15,12 +15,30 @@
 const tenantId = "00000000-0000-4000-8000-00000000c9e1";
 const SHOP = "currency.myshopify.com";
 
+/** The linked product as Shopify has it, at another price than SATURN's. */
+const PRODUCT_901 = {
+  id: "gid://shopify/Product/901", title: "Linen shirt", descriptionHtml: "", vendor: "", productType: "", tags: [], status: "ACTIVE",
+  updatedAt: "2026-12-01T00:00:00Z",
+  media: { nodes: [] },
+  variantsCount: { count: 1, precision: "EXACT" },
+  variants: {
+    pageInfo: { hasNextPage: false, endCursor: null },
+    nodes: [{
+      id: "gid://shopify/ProductVariant/901", sku: "CUR-1", barcode: null, price: "250.00", compareAtPrice: null,
+      inventoryItem: { id: "gid://shopify/InventoryItem/901" }, selectedOptions: [{ name: "Title", value: "Default Title" }],
+    }],
+  },
+};
+
 /** A fake Shopify that records every call; a productSet or a cost update is a price sent. */
 function fakeShopify() {
   const queries: string[] = [];
+  /** Whole bodies of the changes sent. */
+  const sent: string[] = [];
   const impl = (async (_url: string | URL, init?: RequestInit) => {
     const body = JSON.parse(String(init?.body)) as { query: string };
     queries.push(body.query);
+    if (/^\s*mutation/.test(body.query)) sent.push(String(init?.body));
     const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
     if (body.query.includes("productSet(")) {
       return json({
@@ -31,10 +49,14 @@
       });
     }
     if (body.query.includes("inventoryItemUpdate")) return json({ inventoryItemUpdate: { userErrors: [] } });
-    return json({ product: null });
+    if (/query syncProductNode/.test(body.query)) return json({ shop: { currencyCode: "USD" }, product: PRODUCT_901 });
+    const op = /mutation (sync\w+)/.exec(body.query)?.[1];
+    if (op) return json({ [op]: { product: { id: PRODUCT_901.id, updatedAt: PRODUCT_901.updatedAt }, userErrors: [] } });
+    throw new Error(`Unexpected Shopify call: ${body.query.slice(0, 80)}`);
   }) as typeof fetch;
-  const sentPrice = () => queries.some((q) => q.includes("productSet(") || q.includes("inventoryItemUpdate"));
-  return { impl, queries, sentPrice };
+  // Any change counts: product saves use several mutations, not only productSet.
+  const sentPrice = () => sent.length > 0;
+  return { impl, queries, sent, sentPrice };
 }
 
 describe.skipIf(!runDbTests)("No price in another currency reaches Shopify (DB)", () => {
@@ -178,10 +200,15 @@
       "insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency) values ($1, $2, 9000, 'USD')",
       [tenantId, ids.variant],
     );
+    // Both sides last agreed on 250.00; a person then set 275.00 in SATURN.
+    await client.query(
+      "update shopify_variant_links set synced_price_minor = 25000, prices_synced_at = now() - interval '1 day' where organization_id = $1",
+      [tenantId],
+    );
     const shopify = fakeShopify();
     const report = await new ShopifyProductSync(pool, tokens, shopify.impl).pushProduct(tenantId, ids.product);
     expect(report?.problems.filter((p) => p.code.startsWith("push-currency"))).toEqual([]);
-    expect(shopify.queries.some((q) => q.includes("productSet("))).toBe(true);
+    expect(shopify.sent.some((body) => body.includes('"275.00"')), JSON.stringify(report?.problems)).toBe(true);
     const costs = new ShopifyCostSync(pool, tokens, {} as FinanceService, shopify.impl);
     expect(await costs.pushOne(tenantId, SHOP, ids.variant)).toBe(true);
     expect(shopify.queries.some((q) => q.includes("inventoryItemUpdate"))).toBe(true);
--- /dev/null
+++ b/saturn/apps/api/tests/test-isolation.test.ts
@@ -0,0 +1,23 @@
+import { readdirSync, readFileSync } from "node:fs";
+
+import { describe, expect, it } from "vitest";
+
+/**
+ * Integration test files run at the same time on one database. A business id
+ * used by two files lets one file delete the other's business mid-test.
+ */
+describe("integration test files do not share a business", () => {
+  it("every fixed id constant belongs to one integration test file", () => {
+    const dir = new URL(".", import.meta.url).pathname;
+    const owners = new Map<string, Set<string>>();
+    for (const file of readdirSync(dir).filter((f) => f.endsWith(".integration.test.ts"))) {
+      const text = readFileSync(`${dir}/${file}`, "utf8");
+      for (const m of text.matchAll(/\bconst \w+\s*=\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g)) {
+        owners.set(m[1]!, (owners.get(m[1]!) ?? new Set()).add(file));
+      }
+    }
+    expect(owners.size).toBeGreaterThan(20);
+    const shared = [...owners].filter(([, files]) => files.size > 1).map(([id, files]) => `${id}: ${[...files].join(", ")}`);
+    expect(shared).toEqual([]);
+  });
+});
```
