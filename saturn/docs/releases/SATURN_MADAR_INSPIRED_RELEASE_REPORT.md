# Operations-integrity release: report

2026-12-29. Branch `release/operations-integrity`, code at `0e9c0ce484`, on top of live `main` `12933ba301`. **Nothing is pushed, migrated or deployed.**

## State

| Stage | State |
| --- | --- |
| Implemented | Yes, 22 commits (15 are earlier finished work that was never released: currency, audit fixes, part-paid COD) |
| Tested locally | Yes |
| Tested on a preview | Not done: there is no preview environment |
| Migrated or deployed | Not done: needs the owner's approval |
| Verified in production | Not done |

## Checks on the final code

| Check | Result |
| --- | --- |
| API and package tests, with a database | 1,834 passed, 0 failed, 3 skipped |
| Console tests | 385 passed |
| Lint, typecheck, build | Clean |
| Upgrade from the live schema (45 files) | 8 applied; result identical to a fresh database |
| Speed on 7,000 made-up orders | Migrations 0.44 s; Money page query about 0.4 s |
| **Live** code on the migrated database | 1,502 passed, 1 failed. The test marks COD collected with no cash; the database now refuses that. In the live code only a statement import does it, so: no imports during the release |
| Browser, stand-in for Bosta | 15 pages × 7 runs, six roles, Arabic and English, 1440 and 390 px: no errors. Workflows: check, link, record, receive, inspect, refund warning, half-paid statement, one-warehouse person |
| Independent review | Three rounds. 8 findings, then 4 more caused by the fixes; all closed. Last answer: no known code blocker |

**Not checked:** real Bosta answers, a real Bosta statement, real Shopify, lock times on the live database.

## What changed

See [CHANGELOG](../product/CHANGELOG.md), [target architecture](../architecture/MADAR_INSPIRED_SATURN_TARGET_ARCHITECTURE.md) and [migration impact](MIGRATION_IMPACT_REPORT.md).

## What the owner will notice

- "With the courier" falls to about 0, and "Marked shipped, not confirmed" shows about 74,715 EGP (the 71 orders). No money moved; the old number had no proof.
- "The courier owes you" may fall for the same reason.
- Problems gets about 71 new items, one per order.
- Bosta history says "partial": Bosta repeats its newest 50 deliveries.

## The 71 orders

Read only, never changed. 70 have a different number saved from Shopify; #5690 has none. Placed 2025-06-02 to 2025-07-20. The permitted lookup of three numbers was **not done**: it needs the saved Bosta key, which only the running app should decrypt. After the release the "Check with Bosta" button does it.

Before linking any: `je-x` must not be in `SHOPIFY_WRITE_SHOPS`, and no automation may message customers on "delivered". Start with one or two.

## Release plan

Steps 1 to 7 of [the migration report](MIGRATION_IMPACT_REPORT.md#order-of-work). The returns API and console must go live together; one push does that.

## Known limits

- **Statements:** is Bosta's COD column before or after fees? Until a real file answers it, import none. A separate VAT column is ignored, and a total with an unusual name ("Bosta Fees") would count its fees twice. Cash collected is not affected.
- After an unclear answer from Bosta, a second parcel can still be sent after 30 minutes if the sync did not find the first.
- Goods waiting to be shelved lower the sellable number.
- Shopify refunds may be subtracted twice in order profit.
- Only the first Shopify tracking number of an order is kept.
- "Send to customer" in support only saves the reply.
- The list of orders without a shipment stops at 500.

## Next

Call queue with an owner, handover sheet, cancel reasons; then courier payouts. Details and priorities: target architecture.
