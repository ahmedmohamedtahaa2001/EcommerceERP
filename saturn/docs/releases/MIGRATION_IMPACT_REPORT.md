# Migration impact: 8 files, 45 → 53

2026-12-29. **None of these is on the live database.** Timed on a throwaway copy of the live schema with 7,000 made-up orders and payments and 2,000 shipments: all 8 in 0.44 s; no payment amount or status changed there. The upgraded `public` schema is identical to a fresh one. Each file runs in its own transaction.

| File | Tables | Existing rows changed | Lock | Undo |
| --- | --- | --- | --- | --- |
| `20261222000300` store currency | `shopify_connections`: 2 columns | none | brief | drop columns |
| `20261228000100` lead rotation | function | none | none | restore function |
| `20261228000200` payment follows total | trigger on `orders` | none at once; later total changes move **open** payments | brief | drop trigger |
| `20261228000300` repair payment amounts | `payments` | **yes**: open payments whose amount differs from the order total, one payment only, no statement line | row locks | **No old values are kept.** Export them first |
| `20261228000400` release order stock | function | none | none | drop function |
| `20261229000100` part collection | `payments`, `settlement_*` | `collected_minor` filled from statement lines; a payment marked collected on too little cash is reopened, with an audit entry | settlement tables, 5 s limit | needs the audit entries |
| `20261229000200` delivery evidence | `shipments`, `bosta_connections`, `shopify_order_imports`, `exceptions` | Bosta history marked "partial" and set to page 1, so it is read again | brief, 5 s limit | drop columns; the saved page number is lost and not needed |
| `20261229000300` return inspections | `returns.kind`, new table `return_inspections` | none (`kind` takes a default) | brief, 5 s limit | drop table; inspections would be lost |

`20261229000100` stops by itself if a statement file was imported twice.

## Order of work

1. Back up the database (Supabase point-in-time or a dump). Write down the time.
2. Export the payments that `20261228000300` will change (query 1).
3. No statement import from here until step 7.
4. Run the 8 migrations.
5. Run queries 2 to 5.
6. Push the release to `main`; wait until the new version answers `/healthz` and the console loads.
7. Run query 1 again. Old code may have written wrong amounts between steps 4 and 6; if it returns rows, repeat that repair **after** exporting them.

Migrate first: the new code needs the new columns. The old code keeps working on the new schema (it never names the new columns).

## Queries

```sql
-- 1. What the amount repair changes. Export the result before migrating.
select p.id, p.order_id, p.status, p.amount_minor, o.total_minor
  from payments p join orders o on o.id = p.order_id and o.organization_id = p.organization_id
 where p.status in ('pending','pending_collection') and p.amount_minor is distinct from o.total_minor
   and not exists (select 1 from payments x where x.order_id = p.order_id and x.organization_id = p.organization_id and x.id <> p.id)
   and not exists (select 1 from settlement_lines s where s.order_id = p.order_id and s.organization_id = p.organization_id);
-- 2. Expect 53.
select count(*) from operix_meta.applied_migrations;
-- 3. Payment totals by status. Compare with the same query before.
select status, count(*), sum(amount_minor), sum(collected_minor) from payments group by 1;
-- 4. Reopened payments. Read every row.
select object_id, before, after from audit_log where action = 'payment.collection_corrected';
-- 5. Order counts by status. Must equal the counts before.
select status, count(*) from orders group by 1;
```

## Going back

- **Code:** push a revert commit to `main`. The old code runs on the new schema, but it can again record part-paid COD as collected, so stop statement imports first.
- **Database:** leave the new columns in place. Restoring the backup loses every order and edit since; use it only for damage.
