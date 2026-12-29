-- One open "create a parcel" request per order, whatever happens to a lock, a
-- server or a connection. A request without a clear answer stays open until
-- its parcel is found or a signed-in person decides. Additive.
-- Design: docs/integrations/BOSTA_CREATE_GUARANTEES.md

set local lock_timeout = '5s';

alter table shipment_requests
  add column if not exists order_id uuid references orders(id) on delete cascade,
  -- Sent to Bosta as uniqueBusinessReference; saved before the request.
  add column if not exists unique_reference text,
  add column if not exists decided_by uuid references users(id) on delete set null,
  add column if not exists decided_at timestamptz;
comment on column shipment_requests.status is
  'pending: being sent. unknown: no clear answer, the parcel may exist. succeeded, failed: Bosta answered. released: a person checked and allowed another try. superseded: an older open request, before 2026-12-30.';

update shipment_requests q set order_id = o.id
  from orders o
 where q.order_id is null and q.organization_id = o.organization_id
   and q.idempotency_key = 'bosta-create:' || o.id::text;

-- The old rule allowed a second request after 30 minutes. Keep the newest open one.
update shipment_requests q set status = 'superseded'
 where q.status in ('pending', 'unknown')
   and exists (select 1 from shipment_requests n
                where n.organization_id = q.organization_id and n.idempotency_key = q.idempotency_key
                  and n.status in ('pending', 'unknown')
                  and (n.created_at, n.id) > (q.created_at, q.id));

create unique index if not exists shipment_requests_one_open
  on shipment_requests (organization_id, idempotency_key)
  where status in ('pending', 'unknown');
create index if not exists shipment_requests_order_idx on shipment_requests (organization_id, order_id);

create unique index if not exists exceptions_one_open_parcel_review
  on exceptions (organization_id, order_id, reason_code)
  where status = 'open' and reason_code in ('SHIPMENT_CREATE_UNCLEAR', 'SHIPMENT_DUPLICATE', 'SHIPMENT_OF_CANCELLED_ORDER');

-- Only the server writes these records.
revoke insert, update, delete, truncate on shipment_requests from anon, authenticated, ops_app;
