-- Courier evidence: why a shipment is linked to its order, how far the Bosta
-- history was really read, and what a person decided about an order whose
-- status and shipment do not agree. Additive; no order or payment changes.
-- Design: docs/architecture/ORDER_FULFILLMENT_LIFECYCLE.md,
--         docs/integrations/BOSTA_SYNC_ARCHITECTURE.md

set local lock_timeout = '5s';

-- Only the database's own triggers queue a write to Shopify. Without this, a
-- signed-in or anonymous API caller could queue one directly.
revoke execute on function queue_shopify_write(uuid, text, uuid, jsonb, uuid) from public, anon, authenticated;

alter table shipments
  add column if not exists link_method text,
  add column if not exists checked_at timestamptz;
alter table shipments drop constraint if exists shipments_link_method_check;
alter table shipments add constraint shipments_link_method_check
  check (link_method is null or link_method in ('created', 'shopify_tracking', 'reference', 'phone_and_amount', 'manual'));
comment on column shipments.link_method is 'Why this shipment belongs to its order; null for shipments linked before 2026-12-29.';
comment on column shipments.checked_at is 'When the courier was last asked about this parcel on its own.';

-- "Read everything" and "had to stop" are different answers.
alter table bosta_connections
  add column if not exists history_status text not null default 'not_started',
  -- Tracking numbers of deliveries that could not be saved, for another try.
  add column if not exists history_unsaved text[] not null default '{}';
alter table bosta_connections drop constraint if exists bosta_connections_history_status_check;
alter table bosta_connections add constraint bosta_connections_history_status_check
  check (history_status in ('not_started', 'running', 'partial', 'complete', 'failed'));
-- What was saved as done may only mean that Bosta repeated a page, and the
-- saved page number once ran far past the end: read again from the start.
update bosta_connections set history_status = 'partial', history_done = false, history_page = 1
 where history_status = 'not_started' and (history_done or history_page > 1);

-- The answer when a tracking number saved from Shopify was looked up at Bosta.
alter table shopify_order_imports
  add column if not exists tracking_checked_at timestamptz,
  add column if not exists tracking_check text;
alter table shopify_order_imports drop constraint if exists shopify_order_imports_tracking_check_check;
alter table shopify_order_imports add constraint shopify_order_imports_tracking_check_check
  check (tracking_check is null or tracking_check in ('linked', 'not_found', 'conflict'));

alter table exceptions
  add column if not exists outcome text,
  add column if not exists resolved_at timestamptz,
  add column if not exists resolved_by uuid references users(id) on delete set null;

create unique index if not exists exceptions_one_open_shipment_review
  on exceptions (organization_id, order_id, reason_code)
  where status = 'open' and reason_code in
    ('SHIPMENT_NOT_LINKED', 'SHIPMENT_MATCH_CONFLICT', 'SHIPMENT_BEFORE_CONFIRMATION', 'DELIVERY_RESULT_CONFLICT', 'FINAL_RESULT_UNKNOWN');
