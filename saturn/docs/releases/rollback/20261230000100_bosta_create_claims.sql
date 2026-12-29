-- ROLLBACK of 20261230000100_bosta_create_claims.sql
-- LOSES: the reference sent to Bosta, and who decided an unclear request. Export first:
--   select id, order_id, unique_reference, status, decided_by, decided_at from shipment_requests;
-- WARNING: the old code sends an unclear request again after 30 minutes, so a
-- second real parcel becomes possible again. Stop creating Bosta parcels in
-- SATURN before this, and settle every open request first.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261230000100_bosta_create_claims.sql') then
    raise exception '20261230000100_bosta_create_claims.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261230000100_bosta_create_claims.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop trigger shipment_requests_order on shipment_requests;
drop function trg_shipment_request_order();
drop index exceptions_one_open_parcel_review;
drop index shipment_requests_one_open;
drop index shipment_requests_order_idx;
-- "superseded" and "released" are not known to the old code.
do $$ begin
  if to_regclass('operix_meta.pre_release_shipment_requests') is not null then
    update shipment_requests q set status = s.status
      from operix_meta.pre_release_shipment_requests s
     where s.id = q.id and q.status = 'superseded';
  end if;
end $$;
-- No copy, or superseded later: "unknown" says the parcel may exist.
update shipment_requests set status = 'unknown' where status = 'superseded';
-- A person checked and allowed another try: to the old code, that is "failed".
update shipment_requests set status = 'failed' where status = 'released';
alter table shipment_requests drop column order_id, drop column unique_reference,
  drop column decided_by, drop column decided_at;
comment on column shipment_requests.status is null;
grant insert, update, delete on shipment_requests to ops_app;
-- NOT given back: writing rights of anon and authenticated.

delete from operix_meta.applied_migrations where name = '20261230000100_bosta_create_claims.sql';
commit;
