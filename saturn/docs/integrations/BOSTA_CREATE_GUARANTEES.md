# Creating a parcel at Bosta: what can be guaranteed

Checked 2026-12-29 by reading Bosta's public documents and the published code of plugins.
Bosta's API was **not** called, so nothing here is proven against the real Bosta.

- **CONFIRMED**: written in Bosta's own documents, or read in SATURN's code.
- **LIKELY**: shown by a plugin's code, not promised by Bosta.
- **UNKNOWN**: found nowhere.

## Short answer

1. Bosta **does** have a unique reference field: `uniqueBusinessReference`. SATURN now sends it: `SATURN-<order id>-<number>`, the same on every try at one parcel.
2. Bosta **does** document a search by our reference: `POST /deliveries/search` with `businessReference`.
3. Bosta does **not** say what happens when the same unique reference is sent twice. It may refuse, or it may not. So the field is a second safety net, not proof.
4. Bosta does **not** say how soon a new parcel appears in search. So "not found" never proves "not created".
5. SATURN can therefore guarantee that *it* never sends a second request by itself after an unclear answer. It cannot guarantee that Bosta holds only one parcel.

## 1. Bosta's API

Official sources: the API file <https://docs.bosta.co/api/api.yaml> (server date 2026-10-19) and the guides under <https://docs.bosta.co/docs/how-to/>. "L" is the line in `api.yaml`.

| Question | Answer | Label |
| --- | --- | --- |
| Create one | `POST https://app.bosta.co/api/v2/deliveries?apiVersion=1` (L10121). Required: `type`, `cod` (L1130); inside `receiver`: `firstName`, `phone`. For type 10 the guide adds: "dropOffAddress: (required)". | CONFIRMED |
| Create answer | `data` with `_id`, `trackingNumber`, `businessReference`, `state` (code 10, "Pickup requested"), `creationSrc` (example, L10283). | CONFIRMED |
| Unique reference | `uniqueBusinessReference`: "A unique identifier for your order. This reference must be unique across all orders in your system and should not be duplicated." (L1232) | CONFIRMED that it exists |
| Is a repeated unique reference refused? | NOT DOCUMENTED: no error code or text. | UNKNOWN |
| Can it be used again after a parcel is terminated? | NOT DOCUMENTED. Two third-party plugins use a new one each time. | UNKNOWN |
| Idempotency header or key | NOT DOCUMENTED | UNKNOWN |
| `businessReference` | "An ID that uniquely identifies the order to your business" (L1228). Nothing says repeats are refused. | CONFIRMED that it exists |
| Find by tracking number | `GET /deliveries/business/{trackingNumber}` (L10899) | CONFIRMED |
| Search | `POST /deliveries/search` (L10792). Filters (`DeliverySearchParams`): `businessReference` ("Business reference to be searched for."), `mobilePhones`, `trackingNumbers`, `stateCodes`, `type`. | CONFIRMED |
| Search by `uniqueBusinessReference` | NOT DOCUMENTED. It is not in the filters. | UNKNOWN |
| Exact or partial match; what an unknown filter does | NOT DOCUMENTED | UNKNOWN |
| Search paging, order, page size | NOT DOCUMENTED. SATURN's `pageNumber`/`pageSize` are not in the file. | UNKNOWN |
| Shape of the search answer | The file's example shows one delivery. Bosta's WooCommerce plugin reads `data.deliveries[]`, as SATURN does. | LIKELY |
| Key needed for search | A "read" key works only on `GET`, so search needs Read/Write (guide "Get your API key"). The file lists only `Bearer` for search; Bosta's plugin sends its plain API key. | LIKELY that our key works |
| Bulk create | `POST /deliveries/bulk?apiVersion=1` (L10414). Answer: a list of ids, no tracking numbers. Error 1061: "Some deliveries failed, please fix them and upload again." | CONFIRMED |
| Cancel | `DELETE /deliveries/business/{trackingNumber}/terminate` (L10629). A Read/Write key cannot `DELETE`; Full Access is needed. | CONFIRMED |
| Webhook | Carries `_id`, `trackingNumber`, `state`, `timeStamp` and `businessReference` ("The businessReference value that was sent in the creation request"). Not `uniqueBusinessReference`. | CONFIRMED |
| Webhook on creation | "Your webhook is triggered only when an order status changes, not on order creation." So silence proves nothing. | CONFIRMED |
| Rate limits | NOT DOCUMENTED | UNKNOWN |
| Delay before a new parcel is listed | NOT DOCUMENTED | UNKNOWN |
| Is anything saved when Bosta answers 500? | NOT DOCUMENTED | UNKNOWN |

### What plugins do

- **Bosta's own WooCommerce plugin 4.5.7** (`bosta-woocommerce.php`): line 1584 sends `uniqueBusinessReference = "WC_" . $order->get_id()` on creates through `/deliveries/bulk`; line 1544 reads the field back from `/deliveries/woocommerce-data`. So the field is real and stored. Nothing in the code handles a "duplicate" answer.
- **Crates Shipping for Bosta 1.0.0** (third party, `class-cdbs-shipments.php`): line 273 comments "uniqueBusinessReference makes a retry safe", but its message still tells the person to check the dashboard. Line 380 adds an attempt number.
- **Storkplus Sylius plugin 2.1.0** (third party): after an error it searches by `businessReference` and adopts the parcel (`BostaDeliveryManager.php:152`). It sends the same text in both reference fields. Its "Duplicate uniqueBusinessReference" error exists only in its own fake server, so it is not evidence about Bosta.

## 2. How SATURN creates a parcel

There is one path: `POST /v1/shipping/bosta/bulk-create`, used by the To ship page.
`POST /v1/shipments`, the MCP tool `create_shipment` and two sample automations had
no protection and were removed.

1. **Look first.** Bosta's newest deliveries are read once per batch, and each
   order's own references are searched just before sending. A parcel found is
   linked. If Bosta can't be asked, nothing is sent.
2. **Claim in the database** (`claimCreate`). In one transaction, under a lock on
   the order's row: check its state, its parcels (any courier), a tracking number
   from Shopify, open matching questions, its payment in Shopify and its last
   request. Only then save the request as `pending`. The unique index
   `shipment_requests_one_open` refuses a second open request even if the code
   were wrong.
3. **Send**, then save the answer. Only a plain refusal (4xx, not 408, 409 or 425)
   or a connection that was never made means "no parcel". After an earlier unclear
   try, a refusal doesn't either: Bosta may be refusing the repeated reference.
4. **Everything else is unclear** and stays so. Time never settles it. The batch
   stops, the order shows "Unclear" on To ship and a problem is opened
   (`SHIPMENT_CREATE_UNCLEAR`) that can't be closed from the problems list.
   Redirects are not followed: a 3xx is unclear too.
5. **It is settled in two ways only:**
   - A parcel of this order that Bosta says was made **after** the request is found
     (sync, "Check Bosta again" or a person linking its number). A webhook doesn't
     say how old a parcel is, so it links the parcel but settles nothing; the next
     sync does. This is a match, not Bosta's own answer: if that parcel is later
     cancelled, the question is open again instead of allowing a new parcel.
   - A signed-in person with `shipments:write` says there is no (other) parcel: at
     least 30 minutes later, after another check at Bosta, with an explicit
     confirmation, recorded with their name. Without a linked parcel this allows
     one more request, with the same unique reference (the next one if a matched
     parcel of this order was cancelled meanwhile). It also closes the question
     when an older parcel is linked or the order was cancelled.
   A person can also rule out a tracking number that came from Shopify. That covers
   this number only; another one that arrives later stops the order again. SATURN asks Bosta for
   the number itself first: if Bosta has a live parcel with it, "no parcel" is refused
   until it is linked or recorded as not this order's.
   A parcel that may belong to several orders stops them until it is linked or a
   person records "This parcel is not this order's" on the Exceptions page. Any
   other answer doesn't rule it out: the question is asked again when someone
   tries to send the order.
6. **Alarms:** two parcels on the way for one order (`SHIPMENT_DUPLICATE`), or a
   parcel still travelling for a cancelled order (`SHIPMENT_OF_CANCELLED_ORDER`).

Tests: `apps/api/tests/bosta-create-safety.integration.test.ts` runs this on a real
Postgres against a real local HTTP server that cuts connections, answers late,
or answers wrongly. That proves SATURN's side only.

### What stays open

- **Bosta's Shopify app, its dashboard and people can create parcels too.** The app
  can send "all your new orders" by itself, and it looks for *Unfulfilled* orders.
  SATURN marks Shopify fulfilled only from `shipped`. **Use one of the two only,
  and turn the app's auto-sync off if SATURN creates parcels.**
- A parcel linked by hand in the seconds while a request is being sent leaves two
  parcels; the alarm shows it, nothing prevents it.

### Other situations

| Situation | Result |
| --- | --- |
| Two servers or tabs | The order's row lock and the unique index allow one |
| Order renumbered | `businessReference` changes; the record is keyed by order id, which is safe. The unique reference uses the order id |
| Duplicate orders "merged" | The newer order is cancelled; its parcel is **not** cancelled at Bosta; an alarm is raised |
| Two SATURN orders for one real purchase | Different ids, so no key catches it; only the duplicate-order warning does |
| Order split | No split feature found |
| Parcel cancelled, then sent again | Allowed on purpose. Needs a new attempt number, and only after Bosta says 48 or 49 |
| Different Bosta account connected | Old open requests cannot be found in the new account. Keep them in review |

## 3. Failure points

| Failure point | SATURN knows | May be true at Bosta | Safe action |
| --- | --- | --- | --- |
| Stopped before the row is saved | Nothing sent | No parcel | Send |
| Stopped after the row, before or during sending | `pending` | None or one | Look up, else review |
| Timeout or cut connection | Unclear | None or one, perhaps later | Look up, else review |
| 5xx | Unclear | None or one | Look up, else review |
| 2xx unreadable, `data: null`, or no tracking number | Unclear | Probably one | Look up, else review |
| 2xx, then SATURN's database fails | `pending` | **One** | Look up and adopt |
| Success saved, shipment row not saved | Tracking number known | One | Reuse it (works today) |
| 400 with a Bosta error, first send | Refused | LIKELY none | Fix and send again |
| 400 on a resend after an unclear send | Refused **this** request only | The first may exist; this may be the duplicate refusal | Look up. Never mark the order "failed" |
| 401 / 403 | Refused | LIKELY none | Fix the key; same rule on a resend |
| 429 | Too many calls | LIKELY none | Wait; same rule on a resend |
| Lookup finds one exact match | Parcel found | One | Adopt it |
| Lookup finds several | Several | Two or more | Review; a person terminates the extra one |
| Lookup finds none | Not listed **now** | None, or not listed yet | Look again later, then review. Never resend by itself |
| Lookup fails, or returns other references | Nothing | Unknown | Review |

## 4. What can be guaranteed

**Guaranteed by SATURN (tested on a real database, with a stand-in for Bosta)**

- At most one request per order and attempt, across tabs, servers and restarts.
- An unclear answer never leads to another send unless a person decides it, also
  when another parcel of the same order is linked or cancelled meanwhile.
- Every unclear request stays visible until it is settled.

**Cannot be guaranteed**

- That Bosta refuses a repeated `uniqueBusinessReference`.
- That a parcel missing from search does not exist.
- That a person who presses "send again" after checking is right.
- That nothing outside SATURN makes a parcel for the same order.

### Rules the lookup follows

1. Send `businessReference` = order number (the sync and webhooks match on it) **and** `uniqueBusinessReference` = a fixed value from the order id and attempt number. Save both on the request row before sending. Never put a time or random value in them.
2. A resend for the same attempt uses the **same** unique reference.
3. Search by `businessReference`, then compare the reference again in SATURN. If other references come back, the filter was ignored. SATURN then reports "none found"; an unclear request still stays closed for sending, because "none found" never settles one. A **first** send does go ahead after "none found": there the newest deliveries, Shopify's number and open questions are the other checks. The screen does not say that the search itself failed.
4. Parcels already linked, and those cancelled (48, 49), are left out.
5. The Shopify app may use `store:#1234`, which a search for SATURN's number may miss, so the Shopify order name is searched too. `mobilePhones` is **not** searched; phones are only compared in the newest deliveries. A phone match alone is a hint for a person, never an automatic link.

## 5. What a live test must prove (not run)

It needs the owner's approval, because it creates real parcels that must be terminated with a Full Access key. The documents read mention no test environment.

1. Create with a unique reference; record the full answer.
2. Send the identical request again. Refused (which status, code, text), same parcel returned, or a second parcel?
3. Send two identical requests at the same moment. Is only one accepted?
4. Search by `businessReference` at 0, 1, 5, 30 and 120 seconds. When does it appear? Is the match exact? Does the answer include `uniqueBusinessReference`?
5. Search for a reference that does not exist. An empty list, or everything?
6. Cut the connection after sending. Does the parcel exist?
7. Terminate, then create again with the same unique reference. Accepted?

Until steps 2 and 3 are answered, treat `uniqueBusinessReference` as helpful only. Asking Bosta's engineering support the same questions in writing is a cheaper first step.
