# COD and courier fees: what the numbers mean

Checked 2026-12-29 on `release/operations-integrity` (`f128bdd1ff`). No production
data, Bosta account or real statement was used.

**CONFIRMED** = Bosta publishes it. **LIKELY** = follows from published text, not
stated outright. **UNKNOWN** = no evidence; do not guess.

**Conclusion: no published page or file explains the columns of a Bosta statement
export. Keep statement imports blocked.** Today they are not blocked (section 5).

## 1. What Bosta publishes

The help articles date from 2021 and may be out of date.

| Topic | Evidence | Label |
| --- | --- | --- |
| `cod` when creating a delivery | "cash amount to be collected from the customer upon delivery" [API] | CONFIRMED: an instruction, not cash received |
| `cod` in the status webhook | "The amount collected from you customer", "only in Deliverd state" [WEBHOOK] | CONFIRMED: **the same name has the other meaning here** |
| `cod` when reading a delivery | Shown as `cod: 50` on a parcel not yet picked up [API] | LIKELY the amount to collect. After delivery: UNKNOWN |
| Cash and fees are separate wallet entries | Collected Cash Cycle is "added", Bosta Fees is "deducted", "at the end of every day" [TRANSACTIONS] | CONFIRMED for the wallet |
| Is wallet cash before fees? | Follows from the row above | LIKELY gross. For an export column: UNKNOWN |
| What reduces the balance | "cash-outs, shipping fees, packing materials fees, Insurance fees, and VAT" [BALANCE] | CONFIRMED: VAT is listed apart from shipping fees |
| What increases it | "any cash collected, cash refunded, recharged balance, and compensations" [BALANCE] | CONFIRMED: not every credit is COD |
| Refused parcels | "Returned to Origin" counts as a completed order [WALLET] | CONFIRMED: they enter the cycle. Fee amount: UNKNOWN |
| Cash-out (transfer to the bank) | "Once Bosta transfers your revenue to your bank account, the cash-out transaction is deducted" [TRANSACTIONS] | CONFIRMED: separate from collection |
| Cash-out days | Weekly up to five days a week, by monthly orders [CASHOUT] | CONFIRMED for 2021. This account's days: UNKNOWN |
| Is a cash-out net of fees? | The wallet deducts fees daily. The API has a `paymentWay` field with example "Net COD" [API] | LIKELY net. This account's setting: UNKNOWN |
| Cash-out fees | `cashOutFeesAmount`: "flat fee amount charged per cash-out transaction" [API] | CONFIRMED they exist. Applied here: UNKNOWN |
| Collected, not yet transferred | `unpaidCodAmount`: "collected for the business but not yet transferred" [API] | CONFIRMED definition. Before or after fees: UNKNOWN |
| `shipmentFees` | Example `63.949`, no description [API] | UNKNOWN: VAT, COD fee, estimate or final |
| VAT rate | The pricing API has a `vatIncluded` option, default false [API]. A Saudi article says 15% [KSA] | Egypt's rate and whether an export's fees include it: UNKNOWN |
| Deposit, or a fee paid on refusal | `escrowInfo` is "deducted from `cod`"; `flexShippingInfo` is collected "if they refuse to receive the shipment" [API] | CONFIRMED they exist. How a statement shows them: UNKNOWN |
| **Statement export: headers, signs, totals rows** | The wallet lets you "export all the data" [WALLET]; no layout is published | **UNKNOWN** |

Sources: [API] <https://docs.bosta.co/api/api.yaml> ·
[WEBHOOK] <https://docs.bosta.co/docs/how-to/get-delivery-status-via-webhook/> ·
[WALLET] <https://bosta.freshdesk.com/en/support/solutions/articles/36000339387-say-hello-to-bosta-e-wallet-> ·
[BALANCE] <https://bosta.freshdesk.com/en/support/solutions/articles/36000339391-what-s-in-your-e-wallet-s-total-balance-page-> ·
[TRANSACTIONS] <https://bosta.freshdesk.com/en/support/solutions/articles/36000339392-what-s-your-wallet-daily-transactions-> ·
[CASHOUT] <https://bosta.freshdesk.com/en/support/solutions/articles/36000339389-your-bosta-e-wallet-cash-out-transfers> ·
[KSA] <https://bosta.freshdesk.com/en/support/solutions/articles/36000420820-payment-inquiries>

**In the repository:** no real or sanitized statement was found. The statements in
the tests are invented. The two automation templates (`docs/automation/`) hold no
sample file. Egypt Post and J&T were not researched: UNKNOWN.

## 2. Five amounts that must stay apart

Paths are under `apps/api/src/contexts/`.

| Amount | Definition | In SATURN |
| --- | --- | --- |
| **Expected COD** | What the customer should pay at the door | `payments.amount_minor`; follows the order total. Bosta is asked for what is outstanding (`integration/integrations/bosta/service.ts`, `toShip`) |
| **Actual COD collected** | Cash the courier says it took | `payments.collected_minor`: the sum of `settlement_lines.amount_minor` in the payment's currency (`finance/settlements/collections.ts`). True only if the imported column really means collected |
| **Shipping and service fees** | What the courier charges, including refused parcels, COD fee, insurance, packing and VAT | `settlement_lines.deduction_minor` and `deduction_type`. VAT has no type |
| **Net courier settlement** | Collected − fees − VAT ± other wallet entries | Only calculated: `netMinor` (`finance/settlements/service.ts:811`) and "Due to you" (`finance/finance/service.ts:244`) |
| **Outstanding courier balance** | Collected, less fees, less transfers received | **Not stored.** Transfers are not recorded (`remittedMinor` is null) |

**Courier-reported is not money received.** A statement line is the courier's
claim. Only a bank receipt or a cash-out record proves payment, and SATURN has
neither. "Courier owes you now" is really *delivered COD not yet reported
collected*: it falls to zero when the courier reports the cash, which is when the
courier starts owing it.

## 3. Assumptions without evidence

| Where | Assumption |
| --- | --- |
| `finance/settlements/service.ts:81-82` | A column named `COD` / `التحصيل` is cash collected, before fees. It could be the amount to collect |
| `finance/settlements/service.ts:90` | A charge column is recognised by words such as "fee". `VAT`, `ضريبة`, `Insurance` and `Packing Material` are ignored without a message |
| `finance/settlements/service.ts:261,267` | The sign of a fee means nothing: a 60 credit is saved as a 60 charge |
| `finance/finance/order-profit.ts:207` | Any statement line means the order's fees are final, even a line with cash only |
| `wiring.ts:383-385` | Egypt Post and J&T files follow the same rules as Bosta's |
| Console `money.cash.owes`, `money.line.collected` | "Courier owes you now"; Arabic "اتحصّلت فعلاً" (really collected) |
| Console `codr.importHelp`, `codr.net` | The export has tracking, COD and fees in pounds; the net is what the courier will pay |

## 4. Does the arithmetic hold?

**Per payment, yes.** For a due amount of zero or more, `covered + outstanding =
due`, where covered is collected limited to 0…due. Checked for 18 combinations of
due and cash, including negative and excess cash. The branch's own tests cover
part payments, reversals, total changes, re-imports and concurrent imports.

**With the raw collected figure, no.** It can be negative or above the due. A −50
line on a 500 order gives −50 collected and 500 outstanding.

**In the screens, not always.** Each example was reproduced on a local database.

| # | Example | Result |
| --- | --- | --- |
| 1 | A `COD` column holds the amount to collect; one parcel was refused, one is in transit | Both payments become collected in full, the rate reads 100%, there is no warning, and neither order is on the COD page |
| 2 | Shopify order of 500, `partially_paid` with 200 paid | Saved as COD 500, so the customer would be asked for 500 at the door. `authorized` also becomes COD (`integration/integrations/shopify/inbound.ts:336`) |
| 3 | Delivered 500, cost 200, no statement | Money page "Real profit" −200; order profit +300 |
| 4 | Fee 60 and VAT 8.40 columns | Fees 60; VAT is dropped |
| 5 | A cash-only statement on an order with estimated fees of 75 | Profit goes from 225 (estimated) to 300 (shown as final) |
| 6 | A refused parcel with an 87 fee | Missing from the Money page and COD page; present by governorate and by order |
| 7 | EGP 500 and USD 100 orders | Daily report, KPIs and delivery page add them to 600. The morning playbook uses the same sum |
| 8 | An EGP order with a 60 EGP and a 10 USD fee | Order profit and governorate fees show 70 |
| 9 | One delivered and paid, one cancelled, one refused, 500 each | Collection rate 33%; customer "spent" 1,500 |
| 10 | A 500 cash line on a prepaid 500 order | Money page collected: 1,000 |
| 11 | Items 500, discount 100 | By product and by governorate: sales 500, not 400 |
| 12 | The low collection rate alert | Never fires: it reads `cod_collection_rate`, but the metric is `cod_collection_rate_percent` (`customers/crm/service.ts:567`) |

## 5. Imports: the block that is needed

Nothing blocks an import today. `POST /v1/settlements/import` accepts a signed-in
owner or finance user, and any API key with `finance:write`. The console button
and the n8n/Make templates use the same route. The MCP server has no import tool.

Proposed, not built:

1. A table of confirmed statement meanings, per business and courier: exact
   headers, what the cash column means, before or after fees, VAT treatment, fee
   sign, evidence, who confirmed it and when, and who revoked it.
2. A database trigger that refuses a new `settlement_files` row without an active
   confirmation. It covers every route, including an older app version.
3. The same check first in `SettlementService.importWithDetails`, with a clear
   message. A file whose headers differ from the confirmed ones is refused too.
4. Only a signed-in owner may confirm, never an API key. It is audited.

## 6. What would settle it

One sanitized Bosta export and the cash-out receipt for the same period, with at
least one delivered, one refused and one still-open parcel, and one with a fee.
Remove names, phones and addresses first. Then check:

- Is the cash cell empty or zero for the refused and open parcels?
- Does cash − fees − VAT equal the amount in the receipt?
- Are fees positive or negative, and is VAT its own column?

Written answers from Bosta to the same questions would also do.
