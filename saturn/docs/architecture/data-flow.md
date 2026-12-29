# Data flow and write invariants

This document describes how data moves through SATURN today, which rules every write must follow (ROADMAP section 0), and where the code does not yet follow them. The enforcing tests are `apps/api/tests/audit-coverage.test.ts` and `apps/api/tests/data-flow-invariants.test.ts`.

Measured on 2026-11-17 against the live dev database (`saturn`) and the source tree.

## 1. Request path (every HTTP write)

```
client (web console, Shopify/Bosta webhook, API key)
  -> Fastify route            apps/api/src/<domain>/routes.ts
  -> auth + RBAC              auth/request-authenticator.ts, requirePermission(...)
  -> tenant scope             actorAndTenant(requirePrincipal(request))
  -> service                  <domain>/service.ts
  -> Postgres transaction     tenant set with app.tenant_id (packages/db/src/tenant.ts)
       - domain write         <domain>/pg-store.ts
       - outbox event         appendOutboxEvent(client, ...)   [same transaction]
  -> audit writer             recordAudit(request, audit, {...})
  -> HTTP response
```

Reads follow the same path without the write steps. Tenant isolation is enforced by Postgres row-level security on `app.tenant_id`, not only by application filters.

## 2. Background path (events out)

```
outbox_events (unpublished)
  -> OutboxDispatcher.publishPending()   packages/events/src/dispatcher.ts
  -> pg-boss queue                       apps/api/src/events/pg-boss-queue.ts
  -> worker                              apps/api/src/events/worker.ts
  -> idempotent consumer                 packages/events/src/idempotent-consumer.ts (processed_events)
  -> outbound webhooks / notifications   webhooks/*, notifications/*
```

At-least-once delivery. Consumers dedupe on `event_id`.

## 3. Inbound paths (events in)

| Source | Route | Auth (verified in code) | Dedupe (verified in code) | Audit |
| --- | --- | --- | --- | --- |
| Shopify orders | `POST /v1/webhooks/shopify/:tenantId/orders` | HMAC signature from the connected store | `shopify_order_imports` record per import | yes (system actor) |
| Bosta deliveries | `POST /v1/webhooks/bosta/:tenantId` | `Authorization` header equals the business's webhook secret (not a signature) | none found in the route; not yet verified against Bosta's retry behaviour | yes |
| Carrier scans | `POST /v1/webhooks/carriers/:carrier/:tenantId` | HMAC signature (`verifyCarrierSignature`) | durable `processed_events` via `PgProcessedEventStore` (wired in `wiring.ts`) | **no** (known gap) |
| Orders API | `POST /v1/orders` | RBAC principal (API key or session) | `Idempotency-Key` header | yes |
| Bulk import | `POST /v1/products/import`, `/v1/bulk/*` | RBAC | dry-run flag | yes |
| Settlement files | `POST /v1/settlements/import` (phase2 routes) | RBAC (`finance:write`) | unique file hash per business; repeated lines ask first (409) | per phase2 module |

## 4. Write invariants and current status

| Invariant (ROADMAP section 0) | Status | Evidence |
| --- | --- | --- |
| Every table has `tenant_id` and RLS | 77 of 78 tables have RLS. `users` does not (global identity table; memberships link it to tenants). `tenants` has RLS but no `tenant_id` column (it is the tenant). | Live `pg_class` query, 2026-11-17 |
| Every write endpoint that creates or triggers something accepts `Idempotency-Key` | Not met. 94 POST routes; only `orders` references idempotency keys. | `ratchet` in data-flow-invariants.test.ts |
| Every state change writes an audit entry | Met for route modules except `shipments/webhook-routes.ts` (carrier webhook) and the `auth/logout` exemption. The audit test previously skipped every file not named `routes.ts`; it now scans all route files. | `audit-coverage.test.ts`, `data-flow-invariants.test.ts` |
| Every state change emits an outbox event in the same transaction | Not met. Only 2 call sites exist (`catalog/pg-store.ts`, `orders/pg-exception-store.ts`). All 27 route modules with mutations emit none directly. Stock movements (`stock/pg-store.ts`) emit no events. | `outbox ratchet` |
| Money is integer minor units plus currency | Met for the schema (`*_minor` integer columns). One `toFixed` use remains, in the Shopify product-sync payload, which formats for an external API. That is a presentation boundary and is acceptable. | `grep` of `packages/db/src/schema` |
| Phone numbers normalize to E.164 on input | Met for orders and customers (`packages/shared/src/phone.ts`). | unit tests in packages/shared |
| User-facing strings are i18n keys with `ar` and `en` | Partly met. Admin pages use `pages/admin/i18n.ts`; some strings remain inline. | not yet tested |

## 5. Known gaps, in priority order

1. **Outbox events are missing for almost all state changes.** Downstream automations (n8n, notifications, outbound webhooks) cannot react to stock changes, order transitions, or shipment updates. This is roadmap item I-11. Fix per module, then shrink `OUTBOX_BASELINE`.
2. **Idempotency keys are missing on 93 of 94 POST routes.** Retries on flaky networks (Shopify, Bosta, the web console) can create duplicates. Start with stock adjustments, reservations, receipts, and purchase orders. Then shrink `IDEMPOTENCY_BASELINE`.
3. **Carrier webhook writes without an audit entry.** Use a system actor, as the Bosta and Shopify webhooks do. Then delete the entry from `AUDIT_KNOWN_GAPS`.
4. **`users` has no RLS.** Decide whether it is an intentional global table. If so, record the decision as an ADR in `docs/decisions/`. If not, add RLS.
5. **Bosta webhook has no dedupe on the delivery.** Repeat deliveries of the same status change re-run the status update. Confirm whether the status update is idempotent; if not, dedupe on the delivery id.

## 6. How the ratchets work

- `OUTBOX_BASELINE` and `IDEMPOTENCY_BASELINE` list modules that still have the gap.
- A new module that adds mutations without the rule fails the test.
- A module that fixes the gap but stays listed fails the "baseline shrinks" test. Remove it from the list in the same change.

## 7. Route modules by domain (Phase 4)

Each domain owns its routes in `apps/api/src/<domain>/routes*.ts`. `apps/api/src/operations/register.ts` composes them and `apps/api/src/app.ts` mounts that one composition. The old `phase2/`, `phase3/`, and `phase4/` folders are gone.

| Domain | Route file | Routes (count) |
| --- | --- | --- |
| Receiving and putaway | `receiving/routes.ts` | 4 |
| Cycle counts | `inventory/cycle-count-routes.ts` | 4 |
| COD confirmation | `cod/routes.ts` | 3 |
| Risk scoring and gating | `risk/routes.ts` | 2 |
| Returns, refunds, exchanges, claims | `returns/routes.ts` | 12 |
| Settlement import | `settlements/routes.ts` | 1 |
| Reconciliation | `reconciliation/routes.ts` | 3 |
| Dead-letter queue | `dlq/routes.ts` | 3 |
| Routing | `routing/routes.ts` | 1 |
| Purchasing and reorder | `purchase-orders/routes.ts` | 9 |
| Supplier and carrier scorecards | `scorecards/routes.ts` | 2 |
| Tickets, inbox, macros | `inbox/routes.ts` | 8 |
| CRM, consents, segments | `crm/routes.ts` | 5 |
| Automations | `automations/routes.ts` | 6 |
| KPIs and alerts | `kpis/routes.ts` | 2 |
| Playbooks and agent safety | `playbooks/routes.ts` | 4 |
| Sandbox | `sandbox/routes.ts` | 1 |

Shared route helpers (`routeActor`, `routeTenantId`) live in `auth/route-helpers.ts`. Service classes split out of the old `phase2/extra-services.ts` now live in `risk/gate-service.ts`, `returns/exchange-service.ts`, `reconciliation/reconciler-service.ts`, and `inventory/cycle-count-generator.ts`.
