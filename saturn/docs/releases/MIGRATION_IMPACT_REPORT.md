# Migration impact: 10 files, 45 → 55

**None of these is on the live database.** What each file does, its locks, risks and evidence: [MIGRATION_AUDIT.md](MIGRATION_AUDIT.md). Queries: [production-impact-queries.sql](production-impact-queries.sql). Undo files: [rollback/](rollback/).

| # | File | Changes existing rows? |
| --- | --- | --- |
| 1 | `20261222000300_shopify_shop_currency.sql` | No |
| 2 | `20261228000100_lead_rotation.sql` | No |
| 3 | `20261228000200_payment_follows_order_total.sql` | Not at once; later total changes move open payments |
| 4 | `20261228000300_repair_payment_amounts.sql` | **Yes: the amount due of open payments.** Every old amount is kept in `audit_log` |
| 5 | `20261228000400_release_order_stock.sql` | No |
| 6 | `20261229000100_cod_partial_collection.sql` | Only COD marked collected or on a statement |
| 7 | `20261229000200_delivery_evidence.sql` | Bosta history is set to be read again |
| 8 | `20261229000300_return_inspections.sql` | No |
| 9 | `20261230000100_bosta_create_claims.sql` | Old parcel requests get their order; older unclear repeats are marked superseded |
| 10 | `20261230000200_block_statement_imports.sql` | No; statement imports are refused from here on, for old code too |

## What is expected on the live database

Only from read-only queries the owner approved earlier (2026-12-28 and 29). **Nothing new was read for this report.**

| Fact | Source | Meaning |
| --- | --- | --- |
| 6,795 orders in je-x; 6,682 have a COD payment, all `pending` | approved query, 2026-12-29 | Upper limit for file 4 on COD: 6,611 rows (6,682 less the 71) |
| "97% of the store's payments were the sum of the items, not the total" | note in a test, 2026-12-28; not measured again | LIKELY about 6,500 payments change in file 4. The sum before and after is **unknown** |
| 0 COD payments marked collected | same query | File 6 should correct 0 rows |
| 71 shipped orders without a shipment, 74,715 EGP open | approved query | 0 changes: file 4 skips them |

Exact counts, sums, and the split by payment status, order status and part-paid state come from blocks 1 to 7 and 10. **They must be run and read before migrating.**
