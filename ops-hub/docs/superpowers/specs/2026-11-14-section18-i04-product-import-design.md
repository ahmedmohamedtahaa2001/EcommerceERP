# Section 18: product and SKU import from Shopify (I-04) — design

Date: 2026-11-14
Status: written by the agent following the I-03 session pattern (approaches and decisions recorded here; proceeding autonomously per Ahmed's "keep going forward"). No Shopify credentials exist in this environment, so I-04 is built against fakes; live verification joins I-03's live check as the recorded human gate.

## Intent and why

ROADMAP.md I-04: "Pull products and variants (title, SKU, barcode, price, currency, weight) through the GraphQL Admin API into the catalogue, matched by SKU, created when missing and updated when changed. A variant without a SKU is listed as a problem rather than skipped silently." Acceptance: running it twice changes nothing the second time; a report shows created, updated and problem counts.

This is the first consumer of the `AdminTokenManager` from I-03: the import reads the saved Shopify Admin API connection, gets a valid access token transparently, and pages through the store's catalogue with GraphQL.

Non-goals: stock/inventory quantities (I-08 pushes stock the other way), order backfill (I-05), reconciliation (I-06), pushing changes back to Shopify. The import is one-directional: Shopify → ERP catalogue.

## Constraints (carried from Section 18 rules)

- Tables keep `tenant_id` + RLS; the migration grants to `ops_hub_app` and enables the isolation policy like migration 0027 did.
- Secrets never returned, logged, or committed — the import uses the token in memory only.
- New route declared in `packages/contracts/src/openapi.ts` `ROUTE_REGISTRY`; mutating route writes audit records.
- Vitest; DB tests gated by `RUN_DB_TESTS=1`; lint + typecheck green before every commit; `[I-04] …` commit subjects.
- `exactOptionalPropertyTypes: true` — conditional spreads, never `note: string | undefined`.
- Test tenant IDs: `…c501/c502` (shopify.integration), `…c601` (bosta.integration — do NOT reuse), `…c701` (shopify-admin-token). Use a fresh unique id (e.g. `…c801`) for I-04 DB tests.

## Verified upstream behavior (Shopify docs, checked 2026-11-14, pinned API version 2025-01 in `admin-auth.ts`)

- Catalogue fetch: `products(first: 250, after: …)` with `pageInfo { hasNextPage, endCursor }`; the `query` argument can filter by `status` and `updated_at`. Requires `read_products` scope on the token.
- `Product` fields used: `id`, `title`, `status` (`ACTIVE | DRAFT | ARCHIVED`), `tags`, `featuredMedia { preview { image { url } } }` — media is optional; simpler to take `featuredMedia`'s image url as the product image.
- `ProductVariant` fields used: `id`, `title`, `sku` (**nullable**), `price` (a Money scalar — a decimal **string** in the shop's default currency), `barcodes(first: 1) { nodes { value } }` (the old `barcode` String field is deprecated), `inventoryItem { measurement { weight { value unit } } }`.
- **Weight is NOT on `ProductVariant` in this version** — it lives on `InventoryItem.measurement.weight`, a `Weight` object with a numeric `value` and a `unit` of `KILOGRAMS | GRAMS | POUNDS | OUNCES`. `measurement` itself is nullable. (The docs site canonicalizes pinned-version pages to latest content; both 2025-01 and latest fetches showed the same shape, and the deprecation note confirms the moved weight.)
- Shop currency comes from the `shop { currencyCode }` query, not from the variant.
- The variant `title` is the option values joined (e.g. `Small / Blue`); the product `title` is the name.

## Approaches considered

1. **Sync-run record table (chosen): a `shopify_product_syncs` row per run** with counts and the problems jsonb. The roadmap demands "a report shows created, updated and problem counts" — persisting the report lets the console show the result of the last run even after the HTTP response is gone, and later tasks (I-06, I-10) get history for free. Alternative rejected: only `last_synced_at/last_sync_error` columns on `shopify_connections` like Bosta — that cannot hold per-problem detail, and problems are the core of this acceptance.
2. **On-demand "import now" action (chosen): `POST /v1/integrations/shopify/products/import`** mirroring Bosta's "sync now" — the response body is the report, and a row is persisted. No scheduler: catalogue data changes rarely and stock is handled separately (I-08); a manual button plus a report is enough for the acceptance. A scheduled variant can be added later without changing the service (the service takes a clock/token now-argument).
3. **SKU as the only match key (chosen), no Shopify-id column on `products` (chosen):** the local `products` table has no external-id column and the roadmap names SKU as the match. A Shopify product maps onto a local product found via any of its variants' SKUs (the product of the first matched variant); if none of its variants has a matching SKU, a new local product is created. This makes run 2 idempotent by construction: every SKU now exists, so every product is found again and only genuinely changed fields are updated. Consequences recorded below (mixed-SKU products, products without any SKU).
4. **Reuse the catalogue service, not raw SQL (chosen):** the import calls `CatalogService.createProduct/createVariant/updateProduct/updateVariant` with the real store, so all validation, defaults, unique-index races and error mapping stay in one place. Problems (non-fatal per-item failures like invalid SKUs) are caught and recorded rather than aborting the run. Alternative rejected: a bulk SQL upsert — faster but it would bypass SKU pattern validation, barcode uniqueness races and the name-length rules the service owns.
5. **Money via the existing `decimalToMinor` (chosen)** — exported from `integrations/shopify/inbound.ts`, already used by the webhook order import. Same problem code style (`shopify-invalid-price`) so console translations stay consistent.
6. **Weight converted to grams (chosen)** at the fetch boundary: `GRAMS` → value, `KILOGRAMS` → ×1000, `OUNCES` → ×28.3495, `POUNDS` → ×453.592 (rounded to integer, matching `weightGrams integer` in the schema). Null weight or null `measurement` → leave `weightGrams` null.

## The design

### Schema (migration 0028)

New table `shopify_product_syncs`:

- `id uuid pk default random`, `tenant_id uuid → tenants on delete cascade` (RLS like 0027).
- `status text not null` — `running` | `success` | `failed`.
- `fetched integer not null default 0` — Shopify products seen.
- `createdProducts / updatedProducts / createdVariants / updatedVariants integer not null default 0` — the four counters of the report.
- `problems jsonb not null default '[]'` — array of `{ code, shopifyVariantId?, shopifyProductId?, sku?, detail? }` (secret-free by construction).
- `error text` — run-level failure message (empty when success).
- `startedAt / finishedAt timestamptz not null default now()`.
- Index `(tenant_id, started_at)` for "latest runs first".

Grant to `ops_hub_app`, force RLS, isolation policy — same shape as migration 0027.

### Module `apps/api/src/integrations/shopify/product-fetch.ts` (pure, fetch injected)

- `fetchShopifyProducts(shop, accessToken, fetchImpl, options?)` — one `shop { currencyCode }` call plus paged `products(first: 250, after:)` calls, then per product paged `variants(first: 250, after:)`. Returns `{ currencyCode, products: ShopifyProductForImport[] }` where each product is `{ id, title, status, tags, imageUrl, variants: [{ id, title, sku, price, barcode, weightGrams }] }` (weight already converted to grams; barcode from the first of the `barcodes` connection or null).
- Errors → `ShopifyProductFetchError` (422, problem `shopify-product-fetch`) with the GraphQL errors array flattened into a message; throttles/timeouts surface as the same problem.
- Pure like `admin-auth.ts`: `fetch` is injectable so tests use a stateful fake; no DB, no token manager here.

### Module `apps/api/src/integrations/shopify/product-import.ts` (service)

`ShopifyProductImportService` with deps `{ pool, catalog: CatalogService, tokenManager: AdminTokenManager, clock, fetchImpl? }`:

1. Reads the active `shopify_connections` row; no connection / not active → `ShopifyNotConnectedError` (404, like I-03's route-level error). Gets a token via `AdminTokenManager.getAccessToken(pool, tenantId, now)`.
2. Fetches the catalogue (`fetchShopifyProducts`).
3. Creates the run row (`status running`), then per Shopify product:
   - Find the first variant whose SKU exists locally (`variants.getBySku`, trimmed/uppercase-insensitive? — no: SKUs are compared exactly, as the catalogue stores them trimmed; Shopify SKU whitespace is trimmed before compare).
   - Every variant without a SKU → problem `missing-sku` (with shopifyVariantId + product title in detail); it is never silently skipped, and it does not count as created/updated.
   - Duplicate SKU within the same fetch (two variants sharing one SKU) → the first occurrence is imported, later ones get problem `duplicate-sku`.
   - A SKU that fails the catalogue's SKU pattern (e.g. contains `/` or a space) → problem `invalid-sku`, caught from `CatalogValidationError`.
   - Product resolution: if a matched variant exists → its local product is the target (update path); else create the product first (`kind simple`, `nameEn = nameAr = product title`, `status` mapped: ACTIVE→active, DRAFT→draft, ARCHIVED→archived; tag `shopify` appended, image → `images`).
   - Per variant: missing → create under the target product (`priceMinor = decimalToMinor(price)`, `currency = shop currencyCode`, `barcode`, `weightGrams`, `attributes.shopifyVariantId`); existing → compute a diff of barcode/weightGrams/priceMinor/currency and call `updateVariant` only when something changed (this is what makes run 2 a no-op). SKU mismatches between Shopify and the stored value cannot happen (SKU is the lookup key and immutable).
   - Variant-level `DecimalToMinor` failure (Shopify price with >2 decimals is accepted by the regex; a non-numeric price → problem `shopify-invalid-price`).
   - Product-level update path: title change → `updateProduct(nameEn/nameAr)`; status change → update; image/tags merged only when changed. A product whose variants all lack SKUs → problem `no-skus` and nothing is created for it (avoids creating a duplicate product on every run, the one case SKU matching cannot cover).
   - Counts: `fetched` (products seen), `createdProducts/updatedProducts`, `createdVariants/updatedVariants` — per-variant errors count as problems, never crash the run.
4. Finishes the run row (`success`, counters, problems; or `failed` with the error) and returns the report `{ runId, fetched, createdProducts, updatedProducts, createdVariants, updatedVariants, problems }`.

Idempotency argument: run 2 sees every SKU present, so no product is created; every variant diff is empty, so no update fires; problems (missing-sku etc.) recur identically but they are deterministic data problems, not state changes. Nothing in the catalogue changes → "running it twice changes nothing the second time" holds.

### Route, audit, OpenAPI

- `POST /v1/integrations/shopify/products/import` in `integrations/shopify/routes.ts`, preHandler `requirePermission(requestAuth, "products:write")`, actorAndTenant like the other routes; body `{}` (no options for now — a `status` filter can be added later).
- `recordAudit` action `shopify.products.import` with the counts in the details (never secrets).
- `ROUTE_REGISTRY` entry: tag `Catalog`, scope `products:write`, summary "Import products and variants from the linked Shopify store (matched by SKU)". Response shape documented inline in the route file like the existing ones.
- Wiring in `wiring.ts`/`app.ts` follows the existing `ShopifyService` construction pattern; the import service takes the same `fetchImpl` default (`globalThis.fetch`) for tests to override.

### Console (Integrations screen)

- `apps/web/src/lib/api/shopify.ts`: `importShopifyProducts()` → POST the new route; `ShopifyProductImportReport` type (same shape the API returns).
- `IntegrationsPage.tsx` Shopify card gains an "Import products" button (visible when a connection exists): mutation → success toast with the counts (`N created · M updated · K problems`), problems rendered in the same expandable list style as the import-errors card (code + detail per row), AR/EN strings in `i18n.ts`.

### Test strategy

- Unit tests for `product-fetch.ts` (stateful fake fetch: paging, variant paging, weight unit conversions, barcode extraction, GraphQL error mapping).
- Unit tests for the import service with an in-memory fake CatalogService-backed store (the existing fake stores pattern): fresh import, idempotent second run (expect zero creates/updates), missing-sku/duplicate-sku/invalid-sku problems, price/weight/currency mapping, no-skus product, not-connected error, run rows written success + failed.
- Route test (fake-auth harness like `shopify-admin-token.test.ts`): POST route → 200 report + audit record; not connected → 404 translated problem; registry coverage via the existing OpenAPI test.
- DB test (`RUN_DB_TESTS=1`) for migration 0028 + the run-row persistence with a fresh tenant id (`…c801`).

## Open questions (recorded, resolved in the plan if they come up)

- Duplicate SKU across _different local products_: the import updates the matched variant in place, wherever it lives; no reparenting. Recorded as accepted behavior.
- Shopify products with >250 variants: variant pagination handles it; no cap problem.
- Zero products in the store: a `success` run with all-zero counts (report, not error).
