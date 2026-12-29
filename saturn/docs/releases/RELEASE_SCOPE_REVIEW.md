# Release scope, permissions and security review

2026-12-29. Reviewed range: live `main` `12933ba301` → `f128bdd1ff` (23 commits, 262 files, 8 migrations). Fixes made after `f128bdd1ff` are **not** covered here; they had their own review (see the release report).

**Fixed since:** S1 to S5, S7, S8 and S9. S6 stays a release note.

**Answer:** every code commit belongs in this release, and no merge hides a change. One defect should be fixed first (S1, lost product edits after deploy). No way was found for one business to read another's data, or for a direct Supabase caller to reach the new tables and functions.

How it was checked: every commit and merge read; the live schema (45 files) and the release schema (53) built locally with Supabase's default grants and compared; the old and new code run side by side for ten accounts and for API keys; the MCP tools run against both. Nothing touched production.

## Findings

| # | Severity | What happens | Evidence | Smallest fix |
| --- | --- | --- | --- | --- |
| S1 | **P1** | After the migration the store's currency is empty until the first product sync. That sync sends waiting edits **before** it reads products, so each waiting product or cost edit is closed as "skipped" and never sent. The message to the person says it will be sent. The same happens after the store's currency changes | Run locally on both versions, product edit: old code sends it; new code ends `skipped`, Shopify keeps the old title. Cost edits: read in code, same path | In `pending-writes.ts`, keep the edit waiting for `push-currency-unknown` and `push-store-currency-changed`; or read the currency before the edits step |
| S2 | P2 | An API key can put returned stock at **another business's** location: the new inspection route does not check who owns the location. The stock row stays under the caller's business, so it is lost there; nothing is disclosed. `POST /v1/inventory/movements` already does this on live | Run: 200, stock written at the other business's location. A signed-in person is limited by row security | Check that the location belongs to the business in `StockService`, for both routes |
| S3 | P2 | The MCP `refund` tool still fails, now with 500 (404 before): an API key's id is saved in a column that must hold a person | Run on both versions | Save no requester for keys, or refuse keys with a clear message |
| S4 | P2 | If S3 is fixed as it stands, the tool's text "someone else must approve it" is wrong: refunds up to `REFUND_APPROVAL_THRESHOLD_MINOR` (default 1,000 EGP) are approved at once | Read, and run as finance | Always wait for approval when a key asks |
| S5 | P2, already on live | A negative or zero refund is accepted and approved at once | Run: -50 EGP gives 201, approved, on both versions | Refuse amounts that are not above 0 |
| S6 | P2, release note | Hand-made reservations past their time were never released on live. A new job releases all of them within a minute of the deploy | `wiring.ts` `startReservationExpiry` | Count them first (query below) |
| S7 | P3 | The MCP `resolve_exception` answer is not masked; the other tools are | Run with a made-up phone in the problem's data: it came back in full | Pass `client` to `ok()` |
| S8 | P3 | The MCP server cannot close the five parcel problems: they need a signed-in person | Run: 422 | Say so in the tool's text and in `openapi.ts` |
| S9 | P3 | `docs/research/2026-12-28-live-store-findings.md` holds live business and membership ids, a staff login, order numbers and a ready-made SQL write | Read | Remove the ids and the SQL |

**This release closes a hole that is open on live today:** any caller of the Supabase API, signed in or not, can run `queue_shopify_write`, which queues a change (stock included) for Shopify. They need the project's public key and the business id. Migration `20261229000200` removes it. Proven on the local copy of the live schema; the live grants were not read.

## Commits

| Commit | What it does | Migrations | Needs | Belongs |
| --- | --- | --- | --- | --- |
| `d1334ed6f5` | Currency rules; business currency follows the store | `20261222000300` | – | Yes |
| `1472cfa09a` | No price or cost in another currency goes to Shopify | – | `d1334ed6f5` | Yes, with S1 fixed |
| `8e84e2b003` | New records use the business currency | – | the two above | Yes |
| `df3412f279` | Order prices come from the catalog | – | the three above | Yes |
| `f5b8fca834` | Tests: changing an order's money over HTTP | – | `df3412f279` | Yes |
| `cc8013dba6` | Negative stock, leads by role, amount to collect | `20261228000100`–`000300` | – | Yes |
| `bf20c095ba` | Merge; no hidden change | – | – | Yes |
| `17f91c0ac1` | Subtotal after discount; clearer refusals | – | `df3412f279` | Yes |
| `231bb7f4a6` | Order total in the page header; live findings document | – | – | Yes; clean the document (S9) |
| `fe7a40be86` | Merge; no hidden change | – | – | Yes |
| `32c0ee1704` | Part-paid COD | `20261229000100` | `20261228000200` | Yes |
| `8765c1b683` | Merges live `main`. Real conflict work in `pending-writes.ts` and `product-sync.ts`; three product tests now set a store currency | – | – | Yes. Its message says refused edits "stay waiting"; the queue closes them (S1) |
| `2bdc7b3f45` | Browser-test fixes: hidden orders, stock release, shelving, returns, reservation expiry | `20261228000400` | – | Yes |
| `1f8bc33f8e` | Lost leads, reservation text | – | – | Yes |
| `478a7e0561` | Merge; only the changelog conflicted | – | – | Yes |
| `518f46ef61` | Only a linked shipment is proof; account and MCP changes | `20261229000200` | `32c0ee1704` | Yes |
| `14cb405b0f` | Returns inspected unit by unit | `20261229000300` | – | Yes |
| `5421da597a` | Console for the two above | – | both | Yes |
| `b69ea5a560` | Tests; tests refuse a non-local database | – | – | Yes |
| `bf15fca957` | Documents, including the Madar study | – | – | Yes; the study is not needed to deploy |
| `c755d594fc`, `0e9c0ce484` | Review fixes. Both edit `20261229000200`, which is safe only because it was never applied | – | `518f46ef61`, `14cb405b0f` | Yes |
| `f128bdd1ff` | Release report | – | – | Yes |

- **Not in the range:** dependency, lock file, CI, hosting or required environment changes; large binaries; secrets.
- **Tests:** no test file was deleted and none is newly switched off, except one that skips itself when it may not create a database. Five round-robin unit tests went with the code they tested; the database now does that work and has its own tests. Other changed tests follow a deliberate rule change.

## Breaking changes

| Who calls | Before | After |
| --- | --- | --- |
| `POST /v1/orders` | Took the caller's prices | 422 if a price, currency or total differs from the catalog, or a product has no price |
| `POST /v1/returns/:id/disposition` | Existed | Gone (404). Use `/inspection`; `/v1/returns/refused` is new |
| Return `inspected` → `dispositioned` by status button | Allowed | 422 |
| `POST /v1/settlements/import` | `reports:read` | `finance:write`; may answer 409 and ask "skip" or "count" |
| Accounts through an API key | Allowed with `users:write` | 403 always |
| Closing a parcel problem | Text only | Needs an `outcome`, a person, and `shipments:write` |
| `GET /v1/dashboard/today` | `codUnpaid` always there | `null` without finance access |
| Removing stock below zero | Accepted | 409, unless the business allows it |
| Purchase orders, costs, quotes, variants | Any currency | Business currency only |
| Orders read by warehouse roles | 500 on one order | Opens; name and phone empty |

## Deploy together

1. **All 10 migrations before the code.** The new code reads the new columns.
2. **API and console in one push** (returns, problems, statements, dashboard). Open tabs must be reloaded.
3. **MCP server:** restart it from the same commit; the masking is in it.
4. **n8n:** none of the six workflows in `automations/n8n` calls a removed route. Workflows running outside the repository were **not** seen. Check any that posts orders with its own prices, imports statements or manages accounts.
5. **API keys:** any key that imports statements needs `finance:write`.
6. **Right after the deploy,** with nobody editing products or costs: run a full sync and see the store currency in the Health Center. Without the S1 fix, first check that no edit is waiting.

Read-only checks before the deploy:

```sql
-- S1: edits that would be skipped. Expect 0.
select kind, status, count(*) from shopify_pending_writes
 where done_at is null and kind in ('product', 'cost') group by 1, 2;
-- S6: reservations the new job will release at once.
select organization_id, count(*), sum(quantity) from stock_reservations
 where status = 'active' and order_id is null and expires_at <= now() group by 1;
-- Existing keys that lose a right.
select id, name, scopes from api_keys where revoked_at is null;
```

## Financial changes

| Figure | Before | After |
| --- | --- | --- |
| Amount to collect on a new order | Sum of the items | Order total, after discount, with shipping |
| Open payment when the total changes | Stayed | Follows the total. A collected COD payment follows only upwards |
| Payment "collected" | Any statement line | Reported cash covers the amount; otherwise pending or partly collected |
| Courier owes you | Delivered, no statement line; full amount | Courier confirms delivery or reported cash; only the rest |
| With the courier / out for delivery | Order status | Needs a linked, moving shipment; the rest is shown apart |
| Delivered, revenue and profit | Every closed order | Leaves out orders closed after a refusal |
| "Collected" in the digest | Payments on the day they became collected | Statement lines on the day of import |
| "Collected" in KPIs and reports | Full amount of collected payments | Reported cash, at most the amount due |
| Two KPI base counts | A short list of statuses | All but pending, held or cancelled (one); all but label created or cancelled (the other) |
| Courier cost in the scorecard | The customer's cash | The courier's fees |
| Main currency | Most used in orders | The business currency |
| Subtotal after an item edit | Before discount | After discount |

## Permissions

Result of the same request on the old and new code. Only differences are listed.

| Action | Role | Before | After |
| --- | --- | --- | --- |
| Open one order | Warehouse, supervisor | 500 | Yes, without customer |
| Add a lead | Manager, sales, support | Refused | Yes |
| Mark a return received | Warehouse, supervisor | Refused | Yes |
| Receive a refused parcel, inspect | Owner, manager, warehouse, supervisor | – | Yes, at their own locations |
| Close a parcel problem | Sales, support | Yes | Refused |
| Money on the dashboard | All but owner and finance | Shown | Hidden |
| Look a parcel up at Bosta | Anyone who may read orders | – | Yes, read only |

No other result changed for owner, manager, finance or viewer in the actions tried.

**Database:** one new table (`return_inspections`: read with `orders:read`, add with `orders:update` or `inventory:receive`, never edit or delete). Three new functions run with raised rights; each checks membership or permission, has a fixed `search_path`, and refused another business, a viewer, `anon` and `authenticated` where it should. No existing policy or role permission changed.

**API keys** run without row security, as on live, so every query must name the business. A key from another business got 404 on orders, returns and inspections; S2 is the exception.

## Not checked

- Live grants, live data, live API keys, n8n workflows outside the repository.
- `bosta-check` with a connected Bosta account: only its access rules were run.
- Each figure's arithmetic, the repair migration's effect on live rows, and duplicate parcels: other reviews.
- The full test suite and the browser.
