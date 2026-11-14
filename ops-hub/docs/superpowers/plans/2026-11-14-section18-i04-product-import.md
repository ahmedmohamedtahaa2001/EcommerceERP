# I-04 — Product and SKU import from Shopify: execution plan

Spec: `docs/superpowers/specs/2026-11-14-section18-i04-product-import-design.md`
Method: superpowers TDD — every task: write the failing test, watch it fail, implement, watch it pass, lint+typecheck, commit `[I-04] …`.

## Task 1 — Schema + migration 0028 (`shopify_product_syncs`)

- [ ] Test (DB-gated): migration applies; insert/select a run row under tenant `…c801`; RLS blocks cross-tenant read (mirror 0027's test).
- [ ] `packages/db/src/schema/shopify.ts`: `shopifyProductSyncs` table + export; migration SQL (create, indexes, grant, force RLS, isolation policy).
- [ ] Commit `[I-04] sync-run table for product imports (0028)`.

## Task 2 — Pure GraphQL fetcher `product-fetch.ts`

- [ ] RED tests: page-through products (2 pages), variant page-through, weight units KG/G/LB/OZ → grams, null weight/measurement → null, barcode from `barcodes(first:1)` or null, `shop.currencyCode`, GraphQL errors → `ShopifyProductFetchError` with problem `shopify-product-fetch`, HTTP non-2xx.
- [ ] GREEN: implement with injectable `fetch` and injectable page size for tests.
- [ ] Commit `[I-04] pure GraphQL product fetcher`.

## Task 3 — Import service `product-import.ts`

- [ ] RED tests (fake stores + fake fetch, fresh tenant ids):
  - fresh import creates products + variants with mapped fields (title→nameAr/nameEn, price decimal→minor, currency from shop, weight grams, barcode, attributes.shopifyVariantId, tag `shopify`, status mapping, image);
  - second identical run: zero created/updated, report counts stable;
  - changed price/barcode/weight → exactly one updated variant, others untouched;
  - variant without SKU → problem `missing-sku`, not counted;
  - duplicate SKU in one fetch → first wins, later `duplicate-sku`;
  - SKU failing catalogue pattern → `invalid-sku`, run continues;
  - product with no SKU-bearing variants → `no-skus`, nothing created;
  - bad price string → `shopify-invalid-price`;
  - no/not-active connection → `ShopifyNotConnectedError`, failed run row;
  - success run row + failed run row persisted with counters/problems.
- [ ] GREEN: implement service (deps: pool, CatalogService, AdminTokenManager, clock, fetchImpl) with `run` idempotency and run-record bookkeeping.
- [ ] Commit `[I-04] Shopify product import service`.

## Task 4 — Route + OpenAPI + audit + wiring

- [ ] RED route test (fake-auth harness): POST `/v1/integrations/shopify/products/import` → 200 report, audit `shopify.products.import`, 404 when not connected; ROUTE_REGISTRY entry added first so the coverage test drives it.
- [ ] GREEN: route with `products:write`, recordAudit (counts only), wiring of `ShopifyProductImportService` alongside `ShopifyService`.
- [ ] Commit `[I-04] import products route + audit + registry`.

## Task 5 — Console UI + i18n

- [ ] Import button on the Shopify card (connection must exist), counts toast, problems list, AR/EN strings; api client fn + types.
- [ ] Web tests (existing React-testing-library patterns).
- [ ] Commit `[I-04] console import button + report`.

## Task 6 — Close-out

- [ ] Full gates: `pnpm lint && pnpm typecheck`, `RUN_DB_TESTS=1 pnpm test` (from `ops-hub/`).
- [ ] Whole-branch self-review (flag: weaker than a fresh-context reviewer).
- [ ] ROADMAP.md: I-04 `[x]` with details + progress-log entry; tick plan boxes; design status update.
- [ ] Commit `[I-04] close-out: roadmap + plan ticks`.
