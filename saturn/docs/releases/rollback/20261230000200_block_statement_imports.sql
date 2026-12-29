-- ROLLBACK of 20261230000200_block_statement_imports.sql
-- LOSES: every recorded courier approval. Export courier_statement_approvals first.
-- WARNING: statements can be imported again at once, with unconfirmed columns.
-- Order: undo the newest migration first (see MIGRATION_AUDIT.md). Put the OLD
-- application code back before running this. Not for use without approval.
\set ON_ERROR_STOP on
begin;
set local lock_timeout = '5s';
do $$ begin
  if not exists (select 1 from operix_meta.applied_migrations where name = '20261230000200_block_statement_imports.sql') then
    raise exception '20261230000200_block_statement_imports.sql is not applied';
  end if;
  if exists (select 1 from operix_meta.applied_migrations where name > '20261230000200_block_statement_imports.sql') then
    raise exception 'a newer migration is still applied; undo it first';
  end if;
end $$;

drop trigger settlement_files_need_approval on settlement_files;
drop function refuse_unapproved_statement();
drop table courier_statement_approvals;

delete from operix_meta.applied_migrations where name = '20261230000200_block_statement_imports.sql';
commit;
