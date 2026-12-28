# Review of `fix/p0-product-sync-integrity` (2026-12-28)

> **Update, same day:** G1 to G5, G7, G8, G10 and G11 are fixed on this branch, as described in the changelog. G6, G9 and G12 are open and still marked `it.fails`. What follows is the review as it was written before those fixes.

Review only. No product code was changed, and nothing was committed, merged, pushed or deployed. No real or fake store and no production database was used. Everything below was run against an in-memory Shopify (`tests/helpers/fake-shopify-products.ts`) and a throwaway local database. That fake follows Shopify's documentation; it is not Shopify.

**Verdict: don't merge yet.** The branch is safer than what is live, but G1 to G5 can still remove or alter store data, or block an edit for good.

Tests: `apps/api/tests/shopify-product-review.integration.test.ts`. Each gap is an `it.fails` test that states the wanted behaviour; it turns red when the gap is closed, and then becomes a plain `it`.

## Confirmed gaps (each reproduced by a test)

| # | What happens | When | New in this branch? |
| --- | --- | --- | --- |
| G1 | A Shopify variant is deleted | It is added between SATURN's read and `productSet` | No; the window is much smaller now |
| G2 | The edit can never be sent | The product has more than 250 variants (Shopify's documented input limit) | Yes, and better than before: the old code sent only the first 100 variants, which deletes the rest |
| G3 | The formatted description becomes plain text | Any save of a product whose description has HTML | No |
| G4 | Videos, 3D models and images after the 50th are removed; images are replaced if the media read answers without the product | An image is added or removed in SATURN; or that odd answer | No |
| G5 | An `UNLISTED` product becomes a draft | Any save | No |
| G6 | A title, tag, description, vendor or status changed in Shopify is undone | It changed while a SATURN edit of the same product waited | No |
| G7 | A second product is created | A **new** product's `productSet` worked but its answer was lost | No |
| G8 | The edit is lost, and the next pull overwrites it | The server stops after saving and before sending | No |
| G9 | A newer cost is closed with the older one and never sent | It is saved while the first is being sent. By reading, customer, order, address and item edits have the same flaw | No; products are fixed |
| G10 | A Shopify variant stays unknown to SATURN | It is added between the send and the read-back, whose hash hides it until the product changes again | No |
| G11 | Shopify keeps the older value, SATURN then shows it too | Two API servers send the same product (for example during a deploy); the lock is one process's memory | No |
| G12 | The edit stops at `failed` until a person clicks "Send again" | Shopify is unreachable for five tries | No |

"No" means the same test also fails on the base commit `16152521cf` (run there on 2026-12-28).

## Results (2026-12-28, throwaway local databases)

- Review tests: 62 passed. Of these, 15 are `it.fails` tests, so they pass because the gap is there.
- Whole branch with database tests: 831 + 1,008 passed, 3 skipped (`supabase-auth.live.test.ts`). Web: 410 passed. Lint and typecheck: clean.
- Throwaway merge with the currency branch, resolved as in section 3: 1,940 passed, 3 skipped; web 411 passed; types clean.

## What held

45 cases: every call of a send (product read, variant pages, `productSet`) and of a pull (product list, variant pages), each with nine bad answers (HTTP 500/401/429, not JSON, `{}`, `data: null`, missing field, `errors` beside data, broken connection). None deleted or archived anything or was reported as sent; the edit stayed open and went on the next try. The image read is not in that matrix; it fails as G4. A new variant whose answer was lost is linked and not doubled, but takes two retries.

## 1 and 2. Over 250 variants, and the race

**Complete reads are possible** and done (pages of 250; Shopify allows 2,048 variants).

**`productSet` can't be made safe for an existing product.** Its variant list is limited to 250 and deletes what it doesn't name, and its documentation has no "only if unchanged" condition. Reading again just before sending only narrows the gap.

**Recommended:** for a product already in Shopify, stop using `productSet`.

1. `productVariantsBulkCreate` (`PRESERVE_STANDALONE_VARIANT`) for new variants, 250 at a time. Store each returned id at once.
2. `productVariantsBulkUpdate` (`allowPartialUpdates: false`) for variants that differ, 250 at a time, by id.
3. `productVariantsBulkDelete` only for ids a person deleted.
4. `productUpdate` last, naming only changed fields. Images: add there; remove with `fileUpdate` by id.
5. Close the edit only after every call is confirmed.

Nothing is deleted by omission, so G1 and G2 go away together. Keep `productSet` for creating products (up to 250 variants, then bulk create).

A prototype outside the branch passed G1, G2, G3, G5, the video and 50-image cases of G4, a 600-variant save whose second batch failed and was finished by retrying, and a deletion during which another variant was added. Its four mutations are valid for Admin API 2026-01.

**Limits that remain:** the calls are not one transaction, so shoppers can briefly see part of an edit. If two people change the *same* variant at once, the last write wins. Not prototyped: renaming or adding options (`productOptionUpdate`, `productOptionsCreate`), removing images, Shopify's rate limits. Not tried on a real store.

## 3. Currency branch (`review/currency-pricing`)

Conflicts: `pending-writes.ts`, `product-sync.ts` and `CHANGELOG.md`. `VariantFormModal.tsx` conflicts with a plain patch but merged by itself three-way.

As written, that branch closes a blocked edit: the queue marks it `skipped`, and a direct save returns "success" with nothing sent, so it is never queued. Resolution, tried in a throwaway clone:

- Check the currency first in `pushOne` and **throw** `ProductNotSentError` with the money code; extend `NotSentCode`.
- In the queue, remove the `skipped` branch for `MoneyPushBlockedError`. Product and cost edits stay open with reason and code.
- `takeShopifyPrices` must only touch variants in the shop's currency. Without this a waiting edit's EGP 275.00 became EGP 9.00, copied from a USD price.
- If Shopify's answer has no currency, treat the read as incomplete. Otherwise the price merge is skipped and an old price is sent.
- A product without priced variants is not blocked for currency.
- Change the two currency tests that expect `skipped`.

Still to add: the three money codes in `ShopifyEditNotice` (ar and en), and sending again by itself once the currency is corrected (today it uses up the five tries, as G12).

## 4. Queue

States are `pending`, `succeeded`, `skipped`, `failed`; there is no "processing". A crash during a send leaves `pending`, so it is sent again, which is safe for existing products and not for new ones (G7). Recommended:

- Write the queue row in the same transaction as the product change, then send (G8).
- Claim a row with a lease (`claimed_until`) and hold a per-product database lock while sending (G11).
- Close every kind only if the row's version is unchanged (G9).
- Count only refusals towards the five tries; retry outages, throttling and "sync is running" with a growing delay (G12).
- For new products, use a stable identifier (`productSet` accepts a custom id or handle) so a retry finds the first one (G7).
- Send only fields changed since the last agreed copy, as prices already do (G6).
- Store the read-back hash only if its variants are exactly the ones SATURN knows (G10).

## Order of work

1. Before merge: the new save path with images and options (G1 to G5), then G7, G8 and G11.
2. Before or right after: G6, G9, G10, G12.
3. Then merge the currency branch as in section 3 and run both test sets together.
4. Before going live: one supervised check on a disposable product in a test store, with the owner's approval.

## Madar: the `je-x-clothing-brand` entry

Left exactly as found, by the owner's decision of 2026-12-28. It is a Shopify store entry, inactive and not connected, with sync pending, no last sync and 0 runs. The store list was empty at about 20:47 to 20:49 UTC and the entry was there by 20:53:10 UTC. The benchmark scripts never typed text or clicked "add store", and someone was using the same browser then, so a person probably added it. That can't be proven.
