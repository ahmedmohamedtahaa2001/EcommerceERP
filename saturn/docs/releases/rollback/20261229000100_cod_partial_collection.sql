-- ROLLBACK of 20261229000100_cod_partial_collection.sql
-- LOSES: collected_minor and the part-paid state. The cash itself stays in settlement_lines.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261229000100_cod_partial_collection.sql') then
    raise exception '20261229000100_cod_partial_collection.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261229000100_cod_partial_collection.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

do $$ begin
  if to_regclass('operix_meta.pre_release_payments') is null then
    raise exception 'operix_meta.pre_release_payments is missing: the old statuses and dates are not known';
  end if;
end $$;
drop trigger trg_payment_collection_status on payments;
drop function trg_payment_collection_status();

-- Old meaning: a COD order on a statement is "collected", whatever the amount.
-- 1. Orders with a statement line saved after the copy: as the old code would.
create temp table later_lines on commit drop as
  select sl.organization_id, sl.order_id, min(sl.created_at) as at
    from settlement_lines sl
   where sl.order_id is not null
     and not exists (select 1 from operix_meta.pre_release_settlement s where s.id = sl.id)
   group by 1, 2;
update payments p
   set status = 'collected',
       collected_at = case when s.status = 'collected' then s.collected_at else l.at end,
       updated_at = now()
  from later_lines l
  left join operix_meta.pre_release_payments s
    on s.organization_id = l.organization_id and s.order_id = l.order_id and s.method = 'cod'
 where p.organization_id = l.organization_id and p.order_id = l.order_id and p.method = 'cod'
   and p.status not in ('failed', 'returned');
-- 2. All others: exactly the state in the copy.
update payments p
   set status = s.status, collected_at = s.collected_at, updated_at = s.updated_at
  from operix_meta.pre_release_payments s
 where s.id = p.id and p.method = 'cod'
   and not exists (select 1 from later_lines l where l.organization_id = p.organization_id and l.order_id = p.order_id)
   and ((p.status, p.collected_at) is distinct from (s.status, s.collected_at)
        or exists (select 1 from operix_meta.pre_release_settlement x
                    where x.organization_id = p.organization_id and x.order_id = p.order_id));
-- 3. Nothing may keep a status the old code does not know.
do $$ begin
  if exists (select 1 from payments where status = 'partially_collected') then
    raise exception 'part-paid payments are left; nothing was changed';
  end if;
end $$;

alter table payments drop column collected_minor;
drop index settlement_files_tenant_hash_key;

-- The amount trigger as 20261228000200 made it.
create or replace function trg_payment_follows_total() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments p
     set amount_minor = new.total_minor, updated_at = now()
   where p.organization_id = new.organization_id and p.order_id = new.id
     and p.status in ('pending', 'pending_collection')
     and p.amount_minor is distinct from new.total_minor
     and not exists (select 1 from payments other
                      where other.organization_id = p.organization_id
                        and other.order_id = p.order_id and other.id <> p.id);
  return null;
end $$;

revoke all on function trg_payment_follows_total() from public, anon, authenticated;

delete from operix_meta.applied_migrations where name = '20261229000100_cod_partial_collection.sql';
commit;
