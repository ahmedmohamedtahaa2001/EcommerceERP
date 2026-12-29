-- Courier statements can't be imported until someone has shown what their
-- columns mean. Bosta publishes no description of its export, and "COD" is
-- used for both "to collect" and "collected". Enforced here, so every door
-- and every version of the app is stopped. Additive; no statement is changed.
-- Evidence: docs/architecture/COD_AND_COURIER_FEE_SEMANTICS.md

set local lock_timeout = '5s';

create table if not exists courier_statement_approvals (
  organization_id uuid not null references organizations(id) on delete cascade,
  carrier         text not null,
  -- The real statement and transfer receipt that were compared, and the result.
  evidence        text not null check (length(btrim(evidence)) >= 20),
  approved_by     uuid references users(id) on delete set null,
  approved_at     timestamptz not null default now(),
  revoked_at      timestamptz,
  primary key (organization_id, carrier)
);
comment on table courier_statement_approvals is
  'Without an active row, statements of this courier are refused. No screen or API adds one: that comes with the first real statement, together with a check of its exact columns.';

alter table courier_statement_approvals enable row level security;
revoke all on courier_statement_approvals from anon, authenticated, ops_app;
grant select on courier_statement_approvals to ops_app;
drop policy if exists courier_statement_approvals_read on courier_statement_approvals;
create policy courier_statement_approvals_read on courier_statement_approvals for select
  using (organization_id = any ((select app_any_perm_orgs('{payments:read}'::text[]))::uuid[]));

create or replace function refuse_unapproved_statement() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if not exists (select 1 from public.courier_statement_approvals a
                  where a.organization_id = new.organization_id and a.carrier = new.carrier and a.revoked_at is null) then
    raise exception 'settlement-import-blocked: the meaning of % statement columns is not confirmed', new.carrier
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function refuse_unapproved_statement() from public, anon, authenticated;

drop trigger if exists settlement_files_need_approval on settlement_files;
create trigger settlement_files_need_approval before insert on settlement_files
  for each row execute function refuse_unapproved_statement();
