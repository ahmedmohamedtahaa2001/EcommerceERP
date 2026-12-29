# SATURN baseline, before the operations-integrity release

2026-12-29. Labels: CONFIRMED (seen in code, a run or a read-only query), LIKELY, UNKNOWN.

| Fact | Value |
| --- | --- |
| Live code | `main` = `12933ba301`; Railway deploys every push to `main` |
| Live database | 45 migrations, last `20261222000200` (CONFIRMED by read-only query) |
| Preview environment | None. A push to `main` is a production release |
| Migrations | Run by hand (`pnpm db:migrate:operix`); a deploy does not run them |
| Orders on the real store | 6,795 |

## What was wrong

| # | Finding | Label |
| --- | --- | --- |
| 1 | Shopify's "fulfilled" made an order "with the courier", and its cash counted as the courier's, with no shipment | CONFIRMED |
| 2 | 71 orders on the real store are `shipped` with no linked shipment: 74,715 EGP open. 70 carry a number saved from Shopify, 1 (#5690) has none | CONFIRMED |
| 3 | The Bosta history read stopped when Bosta repeated a page, and was saved as complete (50 deliveries read) | CONFIRMED |
| 4 | Status changes could overwrite a newer status | CONFIRMED by reading |
| 5 | Part-paid COD counted as fully collected | CONFIRMED, fixed in `32c0ee1704`, never released |
| 6 | Returns: one answer for the whole parcel; unsellable goods added sellable stock; the screen skipped the decision; refused parcels had no route | CONFIRMED by reading |
| 7 | Failed screens looked empty or "all clear" | CONFIRMED |
| 8 | API keys with `users:write` could create owners; agents (MCP) saw phone numbers | CONFIRMED by reading |

## Test baseline

`32c0ee1704`: 1,995 passed. First merge of `main` and the QA branch (`478a7e0561`): 2,156 passed, 1 failed (an outdated fake store in a test). Full detail: [RELEASE_VALIDATION_PLAN.md](../quality/RELEASE_VALIDATION_PLAN.md).
