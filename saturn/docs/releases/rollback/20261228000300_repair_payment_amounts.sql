-- ROLLBACK of 20261228000300_repair_payment_amounts.sql
-- LOSES: nothing. Payments changed again since the repair are left as they are and counted.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261228000300_repair_payment_amounts.sql') then
    raise exception '20261228000300_repair_payment_amounts.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261228000300_repair_payment_amounts.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

create temp table old_amount (id uuid primary key, old_minor integer, new_minor integer, old_updated_at timestamptz) on commit drop;
do $$ declare kept integer; begin
  if to_regclass('operix_meta.pre_release_payments') is not null then
    insert into old_amount
      select s.id, s.amount_minor, s.order_total_minor, s.updated_at
        from operix_meta.pre_release_payments s
       where s.status in ('pending', 'pending_collection') and s.amount_minor is distinct from s.order_total_minor;
  elsif exists (select 1 from audit_log where action = 'payment.amount_repaired') then
    -- Only when the migration was changed to write these rows (see the audit).
    insert into old_amount
      select distinct on (object_id) object_id::uuid, (before ->> 'amountMinor')::integer,
             (after ->> 'amountMinor')::integer, (before ->> 'updatedAt')::timestamptz
        from audit_log where action = 'payment.amount_repaired' order by object_id, id desc;
  else
    raise exception 'no copy of the old amounts exists; restore them from the backup';
  end if;
  update payments p set amount_minor = a.old_minor, updated_at = a.old_updated_at
    from old_amount a
   where a.id = p.id and p.status in ('pending', 'pending_collection')
     and p.amount_minor = a.new_minor;
  select count(*) into kept from old_amount a join payments p on p.id = a.id
   where p.amount_minor is distinct from a.old_minor;
  raise notice '% payment(s) changed again after the repair and were left as they are', kept;
end $$;

delete from operix_meta.applied_migrations where name = '20261228000300_repair_payment_amounts.sql';
commit;
