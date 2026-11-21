# 03 — Feature Map (2026-11-18)

**Live code base: `ops-hub/`.**
- Since 2026-11-01 there have been 148 commits. The most-changed folders are `apps/api/src` (381 file changes), `apps/web/src` (313), `apps/api/tests` (83) and `packages/db/migrations` (80).
- No commit in that window touched the root `app/`, `lib/` or `components/`, and those folders are now deleted. The root Next.js app is retired.

Where each part of a feature lives:
- Entry point and logic: `ops-hub/apps/api/src/<feature>/`
- Data: `ops-hub/packages/db/src/schema/*.ts`
- UI: `ops-hub/apps/web/src/pages/<feature>/`
- Tests: `ops-hub/apps/api/tests/`, 78 files

Test counts marked ~ come from matching file names, not from tracing imports.

| Feature | API folder(s) | DB schema | Web UI | Tests (~) | API files |
|---|---|---|---|---|---|
| Products / Catalog | catalog/ | catalog.ts | products/ | ~6 | 7 |
| Inventory | inventory/ | inventory.ts | inventory/ | ~1 | 8 |
| Stock movements / adjustments | stock/ | inventory.ts | inventory/ | ~2 | 14 |
| Warehouses | warehouse/ | warehouse.ts | warehouse/ | ~1 | 3 |
| Putaway / Bins | putaway/ | warehouse.ts | warehouse/ | ~1 | 3 |
| Receiving | receiving/ | phase2/3.ts (unverified) | — | 0 | 2 |
| Orders | orders/, domain/order-state-machine.ts | orders.ts, order-events.ts | orders/ | ~1 | 16 |
| Customers | customers/ | orders.ts | customers/ | ~2 | 5 |
| Availability | availability/ | — | — | ~2 | 5 |
| Analytics / Reports / KPIs | reports/, kpis/, delivery-analytics/, scorecards/ | — | analytics/, reports/, performance/, delivery/ | ~2 | 9 |
| Bulk / Import / Export | bulk/, exports/ | — | bulk/, exports/ | ~3 | 7 |
| Audit log | audit/ | audit-log.ts | system/ (unverified) | 3 | 4 |
| Users / Settings / Company | users/, settings/, company/ | core.ts | users/, admin/ | ~4 | 9 |
| Auth / RBAC | auth/, domain/rbac.ts | core.ts | auth/ | 4 | 12 |
| API keys | api-keys/ | api-keys.ts | admin/ (unverified) | 2 | 6 |
| Outbox / Webhooks / DLQ | events/, webhooks/, dlq/ | events.ts, webhook-subscriptions.ts | — | ~2 | 8 |
| Shipments / Bosta / Tracking | shipments/, tracking/ | shipments.ts, bosta.ts | tracking/ | **0** | 9 |
| Shopify integration | integrations/ | shopify.ts | integrations/ | **0** | 18 |
| COD / Settlements / Payments / Reconciliation / Accounting | cod/, settlements/, payments/, reconciliation/, accounting/ | phase2.ts (unverified) | — | 1 | 9 |
| Returns | returns/ | phase2/3.ts | returns/ | ~1 | 3 |
| Risk | risk/ | — | — | ~1 | 3 |
| Purchasing / Suppliers / Reorder | purchase-orders/, suppliers/, reorder/ | phase3.ts (unverified) | — | 1 | 4 |
| CRM / Inbox / Leads / Tickets / Segments | crm/, inbox/, leads/, tickets/, segments/ | leads.ts, phase3.ts | leads/ | ~2 | 8 |
| Automations / Playbooks / Routing / Notifications | automations/, playbooks/, routing/, notifications/ | — | — | ~2 | 10 |
| Agents / MCP | apps/mcp | — | agents/ | unverified | — |
| Platform / Observability / Geo / Meta / Sandbox / Operations | platform/, observability/, geo/, meta/, sandbox/, operations/ | — | dashboard/, system/ | ~5 | 10 |

Cycle counts: no folder found, although ROADMAP P2-S6-T05 is marked done (unverified).

## Orphans and suspicious files
1. **Conflicting root SQL files.** `SUPABASE_SCHEMA.sql` and `SUPABASE_COMPLETE_SCHEMA.sql` both define the same six tables, and the RLS policies are split across `RLS_SETUP.sql` and `SUPABASE_RLS_POLICIES.sql`. All of these are superseded by `supabase/migrations/20261118000000_clean_rbac_schema.sql`, and no live code uses them.
2. **`SUPABASE_FIXES_DRAFT.sql` and `DEMO_DATA.sql`** were written for the old Supabase schema and are now stale.
3. **Firebase leftovers:** `.env.firebase.example` and `docs/archive/FIREBASE_*.md` (5 files).
4. **`hooks/*.ts`** are untracked and have no consumers.
5. **`genz-portal/`** is a separate app; grep finds no imports between it and ops-hub. `genz-portal/nul` is a 0-byte Windows redirect artifact.
6. **`.claude/worktrees/*`** holds stale full copies of the repo.
7. **Unrelated content:** `docs/` (around 390 reverse-engineering docs) and 35 of the 36 workflows in `.github/workflows/` appear inherited from another project.
8. **Generic schema names:** `packages/db/src/schema/phase2.ts` and `phase3.ts` are named by roadmap phase rather than by feature.
