-- ROLLBACK of 20261229000200_delivery_evidence.sql
-- LOSES: link reasons, check times, exception outcomes, list of unsaved Bosta deliveries.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261229000200_delivery_evidence.sql') then
    raise exception '20261229000200_delivery_evidence.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261229000200_delivery_evidence.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop index exceptions_one_open_shipment_review;
alter table exceptions drop column outcome, drop column resolved_at, drop column resolved_by;
alter table shopify_order_imports drop column tracking_checked_at, drop column tracking_check;
-- The saved Bosta position. If the copy is missing, history is only read again.
do $$ begin
  if to_regclass('operix_meta.pre_release_bosta') is not null then
    update bosta_connections b set history_page = s.history_page, history_done = s.history_done
      from operix_meta.pre_release_bosta s
     where s.organization_id = b.organization_id
       and (b.history_page, b.history_done) is distinct from (s.history_page, s.history_done);
  end if;
end $$;
alter table bosta_connections drop column history_status, drop column history_unsaved;
alter table shipments drop column link_method, drop column checked_at;
-- NOT undone: the revoked right to call queue_shopify_write directly. The old
-- code reaches it only through triggers. To be identical to before, add:
-- grant execute on function queue_shopify_write(uuid, text, uuid, jsonb, uuid) to public, anon, authenticated;

delete from operix_meta.applied_migrations where name = '20261229000200_delivery_evidence.sql';
commit;
