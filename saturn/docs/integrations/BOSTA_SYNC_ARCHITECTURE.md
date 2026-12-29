# Bosta sync architecture

Written 2026-12-29 by the Bosta integration specialist. Design only: nothing here is implemented yet.

Labels: **CONFIRMED** (read in code or in Bosta's official documentation), **LIKELY**, **HYPOTHESIS**, **UNKNOWN**.
Code paths are under `apps/api/src/contexts/integration/` unless they say otherwise. Line numbers are from commit `32c0ee1704`; `integrations/bosta/service.ts` is the same file in the release branch (`8765c1b683`).

## 1. Summary

1. **Bosta does not document any paging for the deliveries search.** Its official API file lists five filters and no page, limit, sort, date or total. SATURN sends `pageNumber` and `pageSize`, which are not in that file. This fits what was seen live: every page returned the same newest 50.
2. **SATURN then recorded "all history read", which was false.** A repeated page sets `history_done = true`. An answer with no `deliveries` list does the same.
3. **We do not need paging for the 70 old orders.** Shopify already gave their tracking numbers. Bosta officially documents reading one delivery by its number. SATURN should ask for each one, a few per run.
4. **Matching must be stricter.** The Shopify tracking number is not used at all today, and a phone number alone can link a parcel to an order, including a cancelled one.
5. **A failure halfway through an update is never retried.** The order can stay behind its parcel for good.

## 2. What Bosta officially supports

Main source: **https://docs.bosta.co/api/api.yaml** ("Bosta Server APIs", version 2.0.0). It is the file that the public API Reference page (https://docs.bosta.co/api) loads. Downloaded 2026-12-29, SHA-1 `469382c90c936d06ba0e24a1e521551183f89b39`.

### 2.1 `POST /deliveries/search`

The request body is the schema `DeliverySearchParams`. These are **all** its active properties:

| Parameter (JSON body) | Documented type | Excerpt |
| --- | --- | --- |
| `type` | string | "Type of the delivery (SEND, CASH_COLLECTION, RETURN, RTO, EXCHANGE, CUSTOMER_RETURN_PICKUP)" |
| `trackingNumbers` | array of strings, but the example is one string `'5108002, 5108003'` | "If more than one tracking number, they should be separated by a comma." |
| `mobilePhones` | string | "Customer phone numbers to be searched for." |
| `businessReference` | string | "Business reference to be searched for." |
| `stateCodes` | array of strings | "array of state codes to be searched for." |

| Question | Answer |
| --- | --- |
| Page number, page size, maximum size | **UNKNOWN.** Not in the schema |
| Date filter, sort order | **UNKNOWN.** Not in the schema |
| Total count in the answer | **UNKNOWN.** The documented example is one delivery object, not a list. SATURN's live calls do return `data.deliveries`, so the example is not reliable |
| Which key works | The file lists only `Bearer` for search, while a plain API key works for SATURN in practice. The key guide says a read-only key can call only GET endpoints, so search (a POST) needs a Read/Write key |

Source for keys: https://docs.bosta.co/docs/how-to/get-your-api-key: "An API key of type read is able to only access endpoints with HTTP method of type GET".

**Other Bosta endpoints do document paging, and it differs.** `/pickups` and `/pickups/search` take `page` and `limit` in the query. `/products/list` takes `page` and `limit` in the body. This does not prove that the deliveries search accepts them.

### 2.2 What SDKs say (weaker evidence, and they disagree)

| Source | Endpoint | Parameters |
| --- | --- | --- |
| Official PHP SDK, [`DeliveryClient.php`](https://github.com/bostaapp/bosta-php) | `GET /api/v1/deliveries` | query `pageNumber` (default 0), `pageLimit` (default 50) |
| Official Python SDK, [`ListAllDeliveriesRequest.py`](https://github.com/bostaapp/bosta-python) | `GET /api/v1/deliveries` | query `pageNumber`, `limit`; reads `data.count` |
| Official Java SDK, [`DeliveryService.java`](https://github.com/bostaapp/bosta-java) | `GET /api/v0/deliveries` | query `perPage`, `page`; reads `count` |
| Third party, [anythingmcp](https://github.com/HelpCode-ai/anythingmcp) | `POST /api/v2/deliveries/search` | body `pageNumber`, `pageLimit` |
| Third party, [Bosta.Net](https://github.com/SENESO/Bosta.Net) | `POST /api/v2/deliveries/search` | body `pageId` |

The official SDKs cover older endpoints, not this one. The two third-party projects contradict each other. So `pageLimit` in place of `pageSize` is only a **HYPOTHESIS**. Do not ship it as a guess. Section 9 describes how to settle it.

### 2.3 `GET /deliveries/business/{trackingNumber}`

**CONFIRMED.** Documented as "Business view delivery", for `Bearer` **and** `ApiKey`. It returns the state, type, reference, receiver, `cod`, dates and a timeline. This is the safe base for old orders.

- The `cod` example is 50 while the parcel is still at "Pickup requested". So `cod` is the amount to collect. It does **not** prove that cash was collected.
- The documented timeline steps have no state code and use dates such as `2/8/2021, 14:38:07`. SATURN's own test data has codes and ISO dates. The code must accept both and skip steps without a number code or a valid date.

### 2.4 Webhooks and limits

Source: https://docs.bosta.co/docs/how-to/get-delivery-status-via-webhook

- "Your webhook is triggered only when an order status changes, not on order creation."
- `cod`: "The amount collected from you customer", "only in Deliverd state". SATURN does not store this value on the shipment today.
- The same code can mean different things. "Picked up" (41) is "Out for delivery: when the order type is SEND" and "Out for return: when the order type is CRP, RTO, EXCHANGE". State 46 is listed as "Successful" for exchanges and return pickups.
- **Rate limit: UNKNOWN.** No figure appears in the API file or on the documentation pages read.

## 3. How it works today

| Part | Today | Where |
| --- | --- | --- |
| Sign-in | API key sent as-is; stored encrypted | `integrations/bosta/client.ts` |
| Errors | 15 s timeout. 429: waits as asked (at most 30 s) or 2, 4, 8 s, then gives up. Other errors are not retried in the same run | `client.ts`, `call`, `callOnce` |
| Schedule | Every 10 minutes, plus the `deliveries` step of the hourly sync. One pass per business at a time | `apps/api/src/wiring.ts:710`; `sync/sync-service.ts:399` |
| Listing | Pages 1 to 4, then older pages for up to 60 s | `bosta/service.ts:844` |
| Checkpoint | `history_page` and `history_done`, saved once after the loop | `bosta/service.ts:930` |
| Refresh | Up to 50 active shipments not seen in the listing | `bosta/service.ts:943` |
| Webhook | Stored once in the inbox, applied under the same lock | `bosta/routes.ts`; `wiring.ts`, `bosta:delivery-state` |
| Manual link | `POST /v1/orders/:id/bosta-tracking` | `bosta/service.ts:678` |
| Creating a parcel | Lock per order and a record in `shipment_requests`; a timeout holds for 30 minutes | `bosta/create-guard.ts` |
| Cash | The sync never marks cash collected. Keep it that way | `bosta/service.ts`, `apply` |

`bosta/adapter.ts` is a separate placeholder with made-up endpoints ("placeholders pending verification"). The real integration does not use it. Do not extend it.

## 4. Problems

| # | Priority | Problem | Evidence |
| --- | --- | --- | --- |
| B1 | **P0** | A repeated page marks history complete. A test asserts this wrong result | CONFIRMED `bosta/service.ts:883-888`; `tests/bosta.integration.test.ts:428` |
| B2 | **P0** | The Shopify tracking number is never used to find an order's parcel. The entire "with courier" figure (74,715 EGP) rests on orders with no Bosta check | CONFIRMED `bosta/service.ts:896-905` |
| B3 | **P0** | Links can be wrong. One order with the same phone in 14 days is taken even if the amount differs or the order is cancelled. For a repeated reference, the newest import wins silently | CONFIRMED `bosta/service.ts:497-560` |
| B4 | **P1** | An answer without a `deliveries` list is read as an empty page, so history is marked complete | CONFIRMED `client.ts:270` with `service.ts:881` and `:923` |
| B5 | **P1** | The event is saved before the order moves, in separate transactions. If the move fails, the next run sees the same state and stops, so the order never moves | CONFIRMED `service.ts:583` and the rest of `apply` |
| B6 | **P1** | One bad delivery stops the whole pass; the checkpoint and the refresh are skipped | CONFIRMED `service.ts:892-918`: no error handling per delivery |
| B7 | **P1** | The delivery type is ignored. A return on its way back (41) can show as "out for delivery"; a finished exchange (46) can mark the order returned | CONFIRMED code (`bosta/status.ts`) and Bosta's text. Whether it has happened live: UNKNOWN |
| B8 | **P1** | The refresh takes the newest 50 active shipments each time. Older ones beyond 50 are never refreshed | CONFIRMED `service.ts:933-943`; `shipments/pg-store.ts` sorts newest first |
| B9 | **P1** | A webhook that matches no order is marked processed and forgotten. It tries only the shipment and the reference | CONFIRMED `service.ts:1042-1070`; `wiring.ts` ignores `unmatched` |
| B10 | **P1** | An order keeps one Shopify tracking number: the first in the list. Others are lost | CONFIRMED `integrations/shopify/order-sync.ts:171` |
| B11 | **P1** | After an unclear "create parcel" answer, SATURN may send again after 30 minutes, assuming the sync would have found the first parcel. The sync sees only the newest 50 | CONFIRMED `create-guard.ts` |
| B12 | **P2** | Errors while reading older pages are swallowed and the run reports success | CONFIRMED `service.ts:871-879` |
| B13 | **P2** | "Orders without a delivery" and unmatched counts look the same whether Bosta was asked or not | CONFIRMED `service.ts:819` |
| B14 | **P2** | Reference `OP-<n>` is also tried as Shopify `#<n>`, and Shopify is checked first. This can name the wrong order once the two number ranges meet | CONFIRMED `referenceNames`, `service.ts:111`; `sales/orders/order-number.ts:29` |
| B15 | **P2** | If Bosta gives no update time, the event is dated "now". An old delivery would then look new and could trigger a team alert (alerts look at recent event times) | CONFIRMED `service.ts` (`updatedAt ?? new Date()`); `automation/recipes/service.ts:192` |

**Correction to the current code comment:** `create-guard.ts` says Bosta has no documented way to find a parcel by our reference. The API file does document a `businessReference` filter on search.

## 5. The new sync

### 5.1 Order of work in one run

1. Take the business lock (as today).
2. Read page 1. This is required; if it fails, the run fails.
3. Read further recent pages only while each one brings something new.
4. **Look up known tracking numbers** that have no shipment (section 6). Budget: 40 calls.
5. Refresh active shipments, **least recently checked first**. Budget: 50 calls.
6. Continue older history, only when it is due (5.4).

Tracking lookups come before history because they do not depend on paging. Stop starting new work after 90 seconds in total.

### 5.2 Reading one page

`BostaClient.searchDeliveries` returns `{ deliveries, rawCount, reportedTotal }` and throws `bosta-bad-response` when `data.deliveries` is not a list. `reportedTotal` is the number in `data.count` if one is present, else null. It is undocumented, so it may only **block** completion, never prove it.

A pure function in a new file `bosta/history-rules.ts` classifies the page. The fingerprint is a SHA-256 of the sorted tracking numbers.

| Result | Meaning | Action |
| --- | --- | --- |
| `new` | All numbers are new in this run | Process, save progress, go on |
| `overlap` | Some are new, some already seen | Normal: a new parcel pushed older ones down. Process the new ones, go on |
| `repeated` | Not empty, and nothing is new | Try the next page once. If that repeats too, stop: `partial`, reason `page-repeated` |
| `empty` | A valid empty list | Page 1: complete (no deliveries). Later: complete only if every page before it moved forward |
| `malformed` | No list, or rows without a tracking number | Stop: `partial`, reason `bad-response` |

**When history is `completed`.** All of these must be true:

- the walk reached a valid empty page, or a short page (fewer rows than asked) with at least one new delivery;
- no page was `repeated` or `malformed`;
- every delivery was processed or safely stored for a retry;
- if Bosta reports a total, SATURN has seen at least that many.

A repeated page never completes history.

A short page is accepted as an end because live calls did return 50 rows when 50 were asked for. That is observed, not documented.

### 5.3 Processing one delivery

Each delivery has its own error handling:

- Success: linked, updated or unchanged.
- No sure match: stored for review (section 7).
- Error: stored with outcome `error` and a retry time. The run goes on and ends `partial`.
- Wrong key (401 or 403): the whole run stops as `failed`.

**Save the page checkpoint only after every delivery on that page is processed or stored.** If storing fails, do not move the checkpoint. Save after each page, not once at the end.

Running a page twice is safe: a tracking number is unique per business (`shipments_tenant_tracking_key`), and an unchanged state adds no event.

**Fix for B5.** When the state is already recorded, do not stop. Compare the order with the parcel and finish the missing move. `pathTo` returns nothing when the order is already right, so this is safe to repeat. Two conditions:

- only the order's newest outbound parcel may move the order, so an old returned parcel cannot override a new one;
- a move the state machine does not allow (for example delivered to returned) raises one open exception, `COURIER_STATUS_CONFLICT`, instead of being ignored.

**Event time.** Use the timeline date for the current state, else `updatedAt`. If neither is valid, record the shipment state, do not move the order, and send it to review. Never use "now" for an old parcel.

### 5.4 States

| State | Meaning | Next step |
| --- | --- | --- |
| `not_started` | Never read with the new rules | Start |
| `running` | A run is reading now | If found at the start of a run that holds the lock, the earlier run died: record `interrupted` |
| `interrupted` | The server stopped mid-run | Continue from the last saved page, going back one page |
| `partial` | Something was read, but the end is not proven | Retry at `history_next_try_at` |
| `failed` | Nothing useful could be read | Retry with a growing delay |
| `completed` | The end is proven | A person can ask to read again |

| Reason | Next try |
| --- | --- |
| `budget` (time ran out while moving forward) | Next run |
| `rate-limited`, `provider-error` | 10 min, 30 min, 1 h, 6 h, then every 24 h |
| `page-repeated`, `bad-response`, `total-mismatch` | 24 h |
| `unauthorized` | After the key is changed, or 24 h |

**Do not create a loop.** Today, unfinished history makes the scheduler run again 5 seconds later (`sync/scheduler.ts:19`). With `partial` this would never stop; a similar loop happened before (`docs/product/CHANGELOG.md`: page counter at 117,047). So `continues` is true only for reason `budget`, and `historyPendingTenants` must also check `history_next_try_at <= now()`.

Going back one page on resume covers a small shift caused by removed parcels. It does not prove that nothing was missed; tracking lookups are the safety net.

### 5.5 Undoing the false "history done"

No manual data fix is needed:

1. The migration adds `history_state` with default `not_started`, and a new `history_next_page` with default 1.
2. The new code reads only the new columns. It ignores `history_done` and `history_page`.
3. Every business therefore starts again. If paging still does not work, it becomes `partial: page-repeated`, which is the truth.
4. Keep writing `history_done = (history_state = 'completed')` for one release, so that a rollback still works. **After a rollback the old code would mark it done again**; the new code ignores that.

Re-reading is safe because every write is repeatable.

## 6. Old orders: one lookup per tracking number

**Which orders.** Every order with a Shopify tracking number and no shipment for that number. This covers the 70 orders and the delivered or returned 2026 orders that have no Bosta link, where a number exists. Cancelled orders are looked up last and never moved.

**Steps for each number**

1. Clean the number (7.1). If it is not 6 to 20 digits, store `invalid`; do not call Bosta.
2. Call the existing `getDelivery`.
3. Check that the answer has the same tracking number.
4. Apply the matching rules, then create the shipment and update the order through the lifecycle service.

| Answer | Store | Ask again |
| --- | --- | --- |
| Found and matched | `linked` | Normal refresh |
| Found, but it points to another order | `conflict` | After a person decides |
| "Delivery not found." | `not_found` | After 1, 3 and 7 days, then only by hand |
| Timeout, 429, 5xx | `error` | 10 min, 30 min, 1 h, 6 h, 24 h |
| 401 or 403 | Stop the run | After the key is fixed |

`not_found` means "Bosta did not return it for this account". It never means "there was no shipment". Order #5690 has no number, so it stays "never checked" and needs a person.

**Do not change the 71 orders in bulk.** Each one moves only on Bosta's own answer. Delivered does not mean the cash was collected or settled. Returned does not mean the goods are sellable; they wait for inspection.

**Before the first live run, the Lead should check:**

- that the live store is not in `SHOPIFY_WRITE_SHOPS`. If it is, the `order-status` step would send the new delivered states to the real Shopify store (`sync/sync-service.ts:383`);
- active automations on `order.delivered` (`automation/automations/starter.ts:39`), so customers do not get messages about 2025 parcels;
- one or two orders first, then the rest.

### 6.1 Load

These figures assume about 1 second per call including a 400 ms pause. That is an assumption, not a measurement.

| Work | About 70 orders | About 7,000 orders |
| --- | --- | --- |
| Lookup calls, at least one each | 70 | 7,000 |
| Runs at 40 per run | 2 | 175 |
| Time at one run every 10 minutes | About 20 minutes | About 29 hours |
| Extra time per run | About 40 s | About 40 s |

- The hard limit per run is 4 pages, 40 lookups and 50 refreshes, plus history when due. The 90-second cap wins over these limits.
- On the first 429 that outlasts the client's retries, stop lookups and refreshes for that run. Do not fail the listing already done.
- The hourly sync and the 10-minute timer use the same service and lock. Keep a `last_lookup_at`, so that two runs close together do not spend two budgets.
- Webhooks wait while the lock is held; waiting does not use up their attempts. This is another reason to keep a run under 90 seconds.
- A combined search with `trackingNumbers` could cut the calls. The filter is documented, but its type is unclear and the maximum per call is unknown. Leave it for later, after a supervised check.

## 7. Matching

### 7.1 Cleaning

- **Tracking number:** text only, never a number type. Change Arabic digits to Latin, remove spaces and direction marks. Accept 6 to 20 digits. Do not pull digits out of a link or a sentence.
- **Reference:** as today (`store:#1234`, `#1234`, `1234`), but an `OP-` number matches only SATURN's own numbers.
- **Phone:** the shared `normalizePhone`.

### 7.2 Order of keys

Stop at the first key that decides. **More than one order at any step means review.** Never fall through to a weaker key after a conflict.

| Step | Key | Link automatically when | Recorded as |
| --- | --- | --- | --- |
| 1 | A shipment already has this number | Always that shipment | (keep the first method) |
| 2 | Number saved from Shopify | Exactly one order holds it, and the Bosta reference is empty, names the same order, or names no order | `shopify_tracking` |
| 3 | Reference | Exactly one order, across Shopify names, current and previous numbers | `reference` |
| 4 | Phone window | All of: exactly one order; placed 14 days before to 1 day after the parcel; not cancelled; no Bosta shipment yet; no other known tracking number; the amount to collect equals the parcel's `cod` | `phone_window` |
| – | A person | The person's choice, checked against Bosta | `manual` |
| – | Created by SATURN | – | `created` |

Extra rules:

- **Cancelled order:** never link automatically. Send to review. The manual route already refuses this.
- **Type:** only an ordinary delivery (`SEND` or fulfilment send) may move the order. A return-type parcel can record the way back but never "out for delivery". Exchanges, return pickups and cash collections go to review in this release.
- **Unknown type:** treat as an ordinary delivery only when linked by step 1 or 2; otherwise review.
- **Two parcels for one order** are allowed. **One parcel for two orders** is not possible in `shipments` (unique number), so it goes to review.

Settlement matching already ranks shipment, then Shopify number, then reference (`finance/settlements/service.ts:575`). Keep the two in the same order.

### 7.3 Several tracking numbers on one order

Today `order-sync.ts:171` keeps the first number Shopify lists, and a later sync can replace it. For an order sent twice, that may be the old or cancelled parcel.

Add `shopify_order_imports.tracking_numbers text[]` with every distinct number. Keep `tracking_number` as it is, because settlements read it. Lookups use the list, or the single number when the list is empty. Skip numbers from cancelled fulfilments; check the exact Shopify field against version `2026-01` first.

Older orders get their full list only when Shopify data is read again. How many have several numbers is UNKNOWN.

### 7.4 What the console must say

| Situation | Words |
| --- | --- |
| Number known, not asked yet | Not checked with Bosta yet |
| Bosta did not return it | Bosta has no parcel with this number for this account |
| Several possible orders | Needs review |
| No number | No tracking number: not checked |
| Listing incomplete | Bosta's list is incomplete, so a missing parcel is not proof |

## 8. Data changes (additive)

```sql
-- 1. History state. The old history_page / history_done are no longer read.
alter table bosta_connections
  add column if not exists history_state text not null default 'not_started'
    check (history_state in ('not_started','running','partial','completed','failed','interrupted')),
  add column if not exists history_reason text,
  add column if not exists history_next_page integer not null default 1,
  add column if not exists history_attempts integer not null default 0,
  add column if not exists history_next_try_at timestamptz,
  add column if not exists history_checked_at timestamptz,
  add column if not exists last_lookup_at timestamptz,
  add column if not exists last_pass jsonb;      -- counts and states only

-- 2. How a shipment was linked, and when Bosta was last asked about it.
alter table shipments
  add column if not exists match_method text
    check (match_method in ('created','shopify_tracking','reference','phone_window','manual')),
  add column if not exists carrier_checked_at timestamptz;

-- 3. Every tracking number of an order.
alter table shopify_order_imports
  add column if not exists tracking_numbers text[] not null default '{}';

-- 4. One row per number that is not (yet) linked: lookups and review queue.
create table if not exists bosta_tracking_checks (
  organization_id     uuid not null references organizations(id) on delete cascade,
  tracking_number     text not null,
  outcome             text not null check (outcome in
                        ('linked','not_found','no_match','ambiguous','conflict','invalid','error')),
  order_id            uuid references orders(id) on delete set null,
  candidate_order_ids uuid[] not null default '{}',
  attempts            integer not null default 0,
  next_check_at       timestamptz,
  last_checked_at     timestamptz not null default now(),
  last_error          text,
  state_code          integer,
  business_reference  text,
  primary key (organization_id, tracking_number)
);
```

- Existing shipments keep `match_method` null, shown as "linked before this was recorded". Do not guess it.
- The table holds no names, phones or addresses. Copy the access pattern from `20261221000200_integration_inbox.sql`: members with `shipments:read` read it, only the server writes.
- `bosta_tracking_checks` is a work list, not a second shipment store. The parcel itself stays in `shipments`.
- Choose migration names after the last one in the release branch. Migrate live before the code is pushed.

## 9. Settling the paging question

1. **Ask Bosta** (https://docs.bosta.co/docs/engineering-support-and-faq/contact-the-engineering): the page and limit parameters of `POST /api/v2/deliveries/search`, the maximum size, the order, whether a total is returned, and the rate limit.
2. **Or a supervised, read-only check by the Lead, with the owner's agreement.** Compare tracking numbers from two pages for each documented or published spelling. Record only counts and fingerprints.
3. Then change the parameter in one place, `BostaClient.searchDeliveries`. The rules above need no change.

Until then, keep the current request. The new rules make it safe, and the state is shown as partial.

## 10. What people see

- **`sync_runs` has no "partial" for one step** (`success`, `failed`, `skipped`). In this release, keep the step successful when the current data was read, and say the rest in its summary: `50 checked · 38 linked · 2 need review · older deliveries: Bosta repeats the same page`. If some deliveries failed, mark the step failed with a count, and keep the work that was saved.
- **Integration Health:** show the history state and reason instead of only "complete" or "still reading". Add a warning, `history-incomplete`, with the number of tracking numbers waiting. It is a warning, not critical, because current data can still be fresh.
- **The 10-minute pass** is not in the run list. Show its last result from `last_pass`.
- **Matching screen:** read `bosta_tracking_checks` instead of page 1 of Bosta's list. Show the reason and the candidate orders. Linking uses the existing manual route.

## 11. Files to change

| File | Change |
| --- | --- |
| `integrations/bosta/client.ts` | `searchDeliveries` returns the page object and rejects a malformed answer. `toDelivery` reads `type`, drops invalid dates and steps without a code |
| `integrations/bosta/history-rules.ts` (new, pure) | `pageFingerprint`, `classifyPage`, `historyVerdict`, `nextTryAt`; replaces `pageBringsNew` |
| `integrations/bosta/match-rules.ts` (new, pure) | `normalizeTracking`, `decideMatch`; move `referenceNames` here with the `OP-` rule |
| `integrations/bosta/service.ts` | Split `syncUnlocked` into recent, lookups, refresh, history. New `lookupKnownTracking`, `recordCheck`. Change `orderForReference` and `orderForReceiver` to return all candidates. `apply` finishes a missed move. `shipmentFor` records the method and refuses cancelled orders. The webhook uses the same matcher |
| `integrations/bosta/status.ts` | Status by code **and** type |
| `integrations/bosta/create-guard.ts`, `createOne` | Before sending again after an unclear answer, search by `businessReference`. If the search fails or finds a parcel, do not send. Fix the comment |
| `integrations/bosta/routes.ts` | A review list route; "read history again" with `recordAudit` |
| `integrations/shopify/order-sync.ts` | `applyPull` saves all tracking numbers |
| `sync/sync-service.ts` | `deliveries` summary, `continues` only for `budget`, `historyPendingTenants` uses the new state and time |
| `health/center-service.ts`, `health/center-rules.ts`, `packages/contracts/src/integration-health.ts` | History state, reason, waiting count, new warning |
| `contexts/fulfillment/shipments/{types,pg-store}.ts` | `match_method`, `carrier_checked_at`, least recently checked first |
| `apps/web/src/pages/shipping/MatchingPanel.tsx`, `pages/integrations/BostaCard.tsx`, `pages/integrations/health/*` | Section 10, with Arabic and English text |
| `packages/contracts/src/openapi.ts` | New routes |

## 12. This release or later

| This release | Later |
| --- | --- |
| Page rules, states, no false completion (B1, B4, B12) | The right paging parameter, once confirmed |
| Lookups by Shopify number (B2) | Combined lookups with `trackingNumbers` |
| Strict matching, method recorded, review list (B3, B9, B13, B14) | Full exchange and return-pickup workflow |
| Finish missed moves, one bad delivery does not stop the rest (B5, B6) | Store the webhook's collected `cod` and exception reason as courier **reports** |
| Return-type parcels never show "out for delivery" (B7) | Re-read Shopify history to fill older `tracking_numbers` |
| Fair refresh order, safe event time (B8, B15) | A `partial` status for a single sync step |
| Save all tracking numbers from now on (B10) | |
| Check by reference before sending again (B11) | |

If the release must be smaller, B11 and the matching screen can follow. B1 to B6 and B15 should ship together, because lookups on old orders depend on them.

## 13. Tests

Unit tests go in `tests/bosta-history-rules.test.ts` and `tests/bosta-match-rules.test.ts`. Database tests extend `tests/bosta.integration.test.ts`. The fake Bosta client must be able to page, repeat, fail and return a bad shape.

**The test at `bosta.integration.test.ts:428` must be reversed:** a repeated page gives `partial`, not complete.

| Case | Expected |
| --- | --- |
| Multiple pages | 3 pages of 50, 50, 20: 120 processed once, `completed` |
| Repeated page | `partial`, `page-repeated`, one extra page tried, next try in 24 h, `continues` false |
| Repeat, then a page that moves | The walk goes on |
| Empty page | After real progress: `completed`. After a repeat: `partial` |
| Malformed answer | `partial`, `bad-response`; never complete |
| Total higher than seen | `partial`, `total-mismatch` |
| Duplicate delivery | In one page and across pages: one shipment, one event |
| Overlapping windows | New parcels between two pages: no duplicate, nothing skipped |
| Interrupted | State left `running`: next run records `interrupted` and goes on from the saved page less one |
| Checkpoint recovery | An error on page 3 leaves the checkpoint after page 2 |
| Retry | Order move fails once: the next run moves it, with no second event |
| Partial success | 1 of 50 deliveries fails: 49 saved, 1 stored for retry |
| Completion | State complete: no more history calls |
| Old `history_done = true` | Ignored; reading starts again |
| Historical backfill | 70 numbers at 40 per run: done in 2 runs, no order handled twice |
| Lookup answers | Not found, 429, timeout, 401, a different number returned |
| Matching | Each key; two candidates; Shopify number against reference; phone with another amount; cancelled order; `OP-` against `#` |
| Two numbers on one order | Two shipments; only the newest outbound parcel moves the order |
| Type | Return with 41; exchange with 46 |
| Event time | No valid date: the order does not move, no alert |
| Webhook without a match | Stored for review; linked by Shopify number when known |
| Refresh | 60 active shipments: all are checked within 2 runs |
| Unclear create | A parcel found by reference is linked; nothing is sent twice |
| Cash | A delivered lookup leaves the payment uncollected and unsettled |

## 14. Not checked

- No call was made to Bosta's application API, and nothing live was read. Live figures come from the shared brief.
- The real shape of a live search answer beyond the fields SATURN reads, including whether `count` is present.
- Whether the 70 old parcels are still readable, or belong to the Bosta account now connected.
- How many orders have several tracking numbers, or a courier other than Bosta.
- Whether existing phone matches are wrong. The Lead can list Bosta shipments whose order total differs from the parcel's amount.
- No tests were run for this document.
