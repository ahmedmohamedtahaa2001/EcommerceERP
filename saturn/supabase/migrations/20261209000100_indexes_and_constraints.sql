-- Indexes for the lookups the API runs most, and unique constraints the code
-- already assumes (from the 2026-12 schema audit). Idempotent.
--
-- Plain CREATE INDEX (not CONCURRENTLY): the runner wraps each file in a
-- transaction. On a large database, create these by hand with CONCURRENTLY
-- first; the IF NOT EXISTS below then skips them.

-- COD / profit: "is this order settled?" runs once per order.
create index if not exists settlement_lines_tenant_order_idx
  on settlement_lines (organization_id, order_id) where order_id is not null;

-- Carrier webhooks, Bosta sync and settlement lines look shipments up by tracking number.
-- One shipment per tracking number per business (the code throws when taken).
create unique index if not exists shipments_tenant_tracking_key
  on shipments (organization_id, tracking_number) where tracking_number is not null;
create index if not exists shipments_order_created_idx
  on shipments (order_id, created_at desc);

-- Order history by status and day (recipes, digest, fulfilment clock).
create index if not exists order_events_tenant_status_created_idx
  on order_events (organization_id, to_status, created_at);
create index if not exists order_events_order_status_idx
  on order_events (order_id, to_status, created_at);

-- Per-order subqueries in service context (no RLS org predicate) and FK cascades.
create index if not exists order_lines_order_idx on order_lines (order_id);
create index if not exists payments_order_method_idx on payments (order_id, method);
create index if not exists pick_lines_tenant_order_idx on pick_lines (organization_id, order_id);
create index if not exists pick_lines_order_idx on pick_lines (order_id);
create index if not exists pick_events_line_idx on pick_events (line_id);

-- At most one COD payment per order (scalar subqueries rely on it).
create unique index if not exists payments_order_cod_key
  on payments (organization_id, order_id) where method = 'cod';

-- Settlement and Bosta matching against Shopify imports.
create index if not exists shopify_order_imports_tracking_idx
  on shopify_order_imports (organization_id, tracking_number) where tracking_number is not null;
create index if not exists shopify_order_imports_name_idx
  on shopify_order_imports (organization_id, shopify_order_name);

-- Reconciler and channel imports look orders up by their external id; a
-- race must not create the same external order twice.
create unique index if not exists orders_tenant_channel_external_key
  on orders (organization_id, channel, external_order_id) where external_order_id is not null;

-- Customer merge and per-customer timelines.
create index if not exists orders_customer_idx on orders (customer_id);
create index if not exists addresses_customer_idx on addresses (customer_id);
create index if not exists tickets_tenant_customer_idx on tickets (organization_id, customer_id);
create index if not exists leads_tenant_customer_idx on leads (organization_id, customer_id);
create index if not exists quotes_customer_idx on quotes (customer_id);

-- Stock movement history pages (keyset on created_at, id) per variant / location.
create index if not exists stock_movements_tenant_variant_created_idx
  on stock_movements (organization_id, variant_id, created_at, id);
create index if not exists stock_movements_tenant_location_created_idx
  on stock_movements (organization_id, location_id, created_at, id);
create index if not exists stock_balances_tenant_updated_idx
  on stock_balances (organization_id, updated_at desc, id desc);

-- Deleting a location checks these foreign keys.
create index if not exists stock_movements_location_idx on stock_movements (location_id);
create index if not exists stock_balances_location_idx on stock_balances (location_id);
create index if not exists stock_reservations_location_idx on stock_reservations (location_id);
create index if not exists receipts_location_idx on receipts (location_id);
create index if not exists cycle_counts_location_idx on cycle_counts (location_id);

-- Deleting a webhook subscription cascades to its deliveries.
create index if not exists webhook_deliveries_subscription_only_idx
  on webhook_deliveries (subscription_id);

-- Sync bookkeeping: stale-run recovery and "last finished" per business.
create index if not exists sync_runs_running_idx
  on sync_runs (started_at) where status = 'running';
create index if not exists sync_runs_tenant_finished_idx
  on sync_runs (organization_id, finished_at desc) where finished_at is not null;

-- Audit trail of one object, newest first.
create index if not exists audit_log_tenant_object_idx
  on audit_log (organization_id, object_type, object_id, created_at desc, id desc);
