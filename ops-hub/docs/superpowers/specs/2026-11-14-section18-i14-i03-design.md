# Section 18: carrier-webhook lifecycle fix (I-14) + Shopify Admin API connection (I-03) — design

Date: 2026-11-14
Status: approved by Ahmed (chose "I-14 first, then I-03 foundation" after the approaches were laid out; no Shopify credentials available in this environment — I-03 is built against fakes and is pending a live check when credentials arrive).

## Intent and why

Two tasks from ROADMAP.md Section 18:

1. **I-14 (known defect).** The generic carrier webhook (`POST /v1/webhooks/carriers/:carrier/:tenantId` → `ShipmentService.applyCarrierStatus`) moves an order straight to `shipped` via `orderStore.updateStatus` without going through the order lifecycle, so reserved stock is never deducted. Bosta's path (`integrations/bosta/status.ts` `pathTo` + `OrderLifecycleService.transition`) handles this correctly. Every carrier webhook must take the same lifecycle path, and a test must pin it. The roadmap says fix this **before** adding another courier.
2. **I-03 (foundation).** The Shopify Admin API connection: per-business credentials (Dev Dashboard client id/secret, or a legacy `shpat_` token), automatic token fetch and renewal, a "test connection" action that returns the granted scopes, and secrets never returned by the API. Live verification (real token exchange against a real store) is blocked on the human providing store + credentials; this design covers everything up to that gate.

Non-goals: I-04 (product/SKU import), I-05 (order backfill), I-06 (reconciliation), I-08 (stock push), I-09 (fulfillment push) — those need I-03 live-verified first. No GraphQL data calls beyond the token test call.

## Constraints (from ROADMAP.md global rules + Section 18 rules)

- Every table keeps `tenant_id` + RLS; migration must grant to `ops_hub_app` and enable isolation policy like migration 0024 did for `shopify_connections`.
- Secrets (client secret, access token, legacy token, webhook secret) are stored in the DB, never returned by any API response, never logged, never committed.
- New endpoints are declared in `packages/contracts/src/openapi.ts` (`ROUTE_REGISTRY`) — the OpenAPI coverage test fails otherwise.
- New mutating endpoints write audit records.
- Tests: Vitest; DB integration tests run with `RUN_DB_TESTS=1` against the dev Postgres stack. Lint + typecheck green before any commit.
- Roadmap commit format: `[I-14] …`, `[I-03] …`.

## Verified upstream behavior (Shopify docs, checked 2026-11-14)

- Client credentials grant: `POST https://{shop}.myshopify.com/admin/oauth/access_token`, `Content-Type: application/x-www-form-urlencoded`, body `grant_type=client_credentials`, `client_id`, `client_secret`. Never send a `scope` parameter.
- Response: `{ "access_token": "...", "scope": "read_products", "expires_in": 86399 }`. Token is valid 24 h; to refresh, send the same request again. The `scope` field is the granted scopes (what the token carries) — that is what we display.
- Errors: wrong credentials / store not in the org → non-2xx (`shop_not_permitted` etc.). `expires_in` is read, never hard-coded.
- The token authenticates the GraphQL Admin API via `X-Shopify-Access-Token` header.
- A legacy custom-app token starts with `shpat_` (32 hex chars) and does not expire.

## Approaches considered

1. **Reuse the Bosta status plumbing for I-14** (chosen): pass `OrderLifecycleService` into `ShipmentService` and walk `pathTo(current, target)` exactly like `BostaService` does. Minimal diff, one shared definition of "which steps an order can be taken through automatically". Alternative rejected: a second copy of `pathTo` in shipments — drifts from the Bosta path the roadmap explicitly names.
2. **Token model for I-03** (chosen): store the connection type (`dev_dashboard` | `legacy_token`) plus credentials/token, cache the 24 h dev-dashboard access token in the DB with its expiry, refresh it transparently when within a 60 s buffer, and accept a pasted legacy `shpat_` token directly. Alternatives rejected: runtime env-based credentials (per-tenant is a Section 18 rule: "credentials live in the database per business"); OAuth redirect flow (wrong grant type for org-owned stores; the roadmap picked Dev Dashboard credentials explicitly).
3. **Verify-before-save** (chosen, mirrors Bosta's `saveConnection`): a wrong client secret or revoked legacy token is refused at save time with a translated problem, not discovered at first sync.

## The design

### I-14 — carrier webhook through the lifecycle

- `ShipmentServiceDeps` gains `lifecycle?: Pick<OrderLifecycleService, "transition">`.
- In `applyCarrierStatus`, when the normalized status is `carrier_accepted`: read the order's current status, compute `orderTargetFor(status)` (imported from `integrations/bosta/status.ts`), and walk `pathTo(current, target)` calling `lifecycle.transition` per step (actor `null`, note `Carrier: <raw status>`), replacing the direct `orderStore.updateStatus`. The direct-update fallback stays only for deps without a lifecycle (existing unit tests), and the fallback path is documented as test-only.
- `wiring.ts` passes the app's `OrderLifecycleService` into `ShipmentService`. Construction order is adjusted if needed.

### I-03 — Shopify Admin API connection

**Schema** (migration on `shopify_connections`, all nullable except where stated):

- `auth_type text` — null = Admin API not configured (webhook-only, today's state); `dev_dashboard` or `legacy_token`.
- `client_id text`, `client_secret text` — Dev Dashboard credentials.
- `admin_token text` — pasted legacy `shpat_` token.
- `token text`, `token_expires_at timestamptz`, `token_scopes text` — cached access token from the last successful grant.
- `last_test_at timestamptz`, `last_test_error text` — result of the latest verification.

**Module `apps/api/src/integrations/shopify/admin-auth.ts`** (pure, fetch injected):

- `requestClientCredentialsToken(shop, clientId, clientSecret)` → `{ accessToken, scopes, expiresIn }`; throws `ShopifyAdminAuthError` (422, problem `shopify-admin-auth`) with the upstream status.
- `verifyLegacyToken(shop, token)` → `{ shopName, scopes: null }` via GraphQL `shop { name }`; 401/403 → invalid token.
- `fetchShopName(shop, accessToken)` — the GraphQL probe shared by both.

**Token manager** (`admin-token.ts`, DB-backed):

- `getAccessToken(pool, tenantId, now)` → connection row; `legacy_token` returns `admin_token`; `dev_dashboard` returns the cached token when `now < expires_at − 60s`, else requests a new one and persists `{token, expires_at, scopes}` in the same tenant transaction. `expires_at = received_at + expiresIn`.

**Service** (`service.ts` additions):

- `ShopifyConnectionView` gains `authType`, `hasClientCredentials`, `hasAdminToken`, `scopes`, `lastTestAt`, `lastTestError` (never any secret/token).
- `saveConnection` accepts `adminAuth?: { authType, clientId?, clientSecret?, legacyToken? }`:
  - `dev_dashboard`: `clientId` required; `clientSecret` required when none saved; credentials verified live (token request) before saving; on success persist token + scopes + `last_test_at`.
  - `legacy_token`: token must match `/^shpat_[0-9a-f]{32}$/` and is verified live (GraphQL shop probe) before saving.
  - Empty `clientSecret`/`legacyToken` on update keeps the stored one (same pattern as `webhookSecret`).
  - Verification failure → `ShopifySettingsError` (422) whose message says the credentials were refused by Shopify; nothing is saved.
- `testConnection(tenantId)` → re-runs the live check for the saved connection, updates `last_test_at`/`last_test_error`, returns `{ ok, shopName, scopes }`; throws 422 with detail on failure.

**Routes**:

- `PUT /v1/integrations/shopify` — extended body (unchanged URL), audited as today.
- `POST /v1/integrations/shopify/test-connection` — `settings:write`, audited, returns the test result. Declared in `ROUTE_REGISTRY`.

**Web console** (`IntegrationsPage.tsx` Shopify card + `lib/api/shopify.ts` + i18n AR/EN):

- An "Admin API" section: auth-type select (not configured / Dev Dashboard / legacy token), client-id/secret inputs (secret write-only with "saved" hint), legacy-token input, "test connection" button showing shop name + scopes on success and the problem message on failure.
- Fields disabled without `settings:write`.

## What the builder decides

Exact i18n wording (AR/EN), minor UI layout, fake-token shape in tests, and whether `getAccessToken` is exposed through `service.ts` or consumed directly by later tasks (I-04+). Everything above (names, files, statuses, endpoints, rules) is fixed.

## Live-verification gate (recorded)

I-03 acceptance is complete **except** the live check against a real store, which needs the human to provide: store address + Dev Dashboard Client ID/secret (or a legacy `shpat_` token). This is the same blocker ROADMAP.md already records on I-03.
