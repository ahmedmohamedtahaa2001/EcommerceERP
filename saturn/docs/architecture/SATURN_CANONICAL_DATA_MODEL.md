# SATURN — canonical data model

The entities every screen, report and provider maps to. Canonical tables hold
SATURN's single version of each thing; provider data is linked to it through
identity-map ("link") tables, never copied into a second entity table.

```mermaid
erDiagram
  organizations ||--o{ customers : has
  organizations ||--o{ products : has
  products ||--o{ variants : has
  organizations ||--o{ locations : has
  variants ||--o{ stock_balances : "on hand per location"
  stock_balances ||--o{ stock_movements : "ledger"
  customers ||--o{ orders : places
  orders ||--o{ order_lines : contains
  order_lines }o--|| variants : of
  orders ||--o{ order_events : timeline
  orders ||--o{ shipments : "sent as"
  shipments ||--o{ shipment_events : tracking
  shipments ||--o{ shipment_requests : "create log"
```

| Entity | Table | Key facts | Money |
| --- | --- | --- | --- |
| Organization (business) | `organizations` | tenancy boundary; every row carries `organization_id`, RLS on it | — |
| Customer | `customers` | phone normalised (+20), governorate from `packages/domain/geo.ts` | — |
| Product / Variant | `products`, `variants` | SKU unique per org; kind `product` or `material` (`MAT-…`, never sent to Shopify) | minor units (piastres), EGP |
| Location | `locations` | Shopify locations as `SHOPIFY-<id>`; materials refused there by triggers | — |
| Stock | `stock_balances`, `stock_movements` | movements are the ledger; balances are the running total; reservations separate | cost in minor units |
| Order | `orders`, `order_lines`, `order_events` | state machine in `packages/domain/order-state-machine.ts`; events record `source` (person, api key, shopify, courier, customer, automation, saturn) | minor units; Shopify totals kept as reported |
| Shipment | `shipments`, `shipment_events`, `shipment_requests` | carrier status vocabulary from `@saturn/integrations`; final states never reopen | COD in minor units |
| Exception | `exceptions` | open/resolved, `due_at` for SLA | — |

Provenance on every synced row: the link table's `synced_at` / hash /
`shopify_updated_at`, and on events the `source` column. Integration plumbing
(not business entities): `integration_inbox` (in), `shopify_pending_writes`
(out), `sync_runs` (history), `dlq_entries` (platform errors).

Rules: money is integer minor units with a currency; times are `timestamptz`
in UTC, shown in Africa/Cairo; provider ids are stored as text.
