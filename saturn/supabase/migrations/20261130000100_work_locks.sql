-- =============================================================================
-- Work locks: who is working on a ticket, a problem (order exception) or a
-- COD confirmation task right now. One row per item, so two people can never
-- hold the same item. A lock is live while its holder's screen keeps sending
-- a heartbeat; once heartbeats stop (tab closed, laptop asleep) it expires on
-- its own and anyone can take the item. The API rejects changes to a locked
-- item from anyone except its holder.
-- =============================================================================
create table work_locks (
  organization_id uuid not null references organizations(id) on delete cascade,
  object_type     text not null check (object_type in ('ticket', 'exception', 'cod_task')),
  object_id       uuid not null,
  user_id         uuid not null references users(id) on delete cascade,
  started_at      timestamptz not null default now(),
  heartbeat_at    timestamptz not null default now(),
  primary key (organization_id, object_type, object_id)
);
create index work_locks_user_idx on work_locks (organization_id, user_id);

alter table work_locks enable row level security;
create policy work_locks_read on work_locks for select
  using (app_has_perm(organization_id, 'orders:read'));
create policy work_locks_insert on work_locks for insert
  with check (app_has_any_perm(organization_id, array['orders:create', 'orders:update', 'orders:cancel']));
create policy work_locks_update on work_locks for update
  using (app_has_any_perm(organization_id, array['orders:create', 'orders:update', 'orders:cancel']))
  with check (app_has_any_perm(organization_id, array['orders:create', 'orders:update', 'orders:cancel']));
create policy work_locks_delete on work_locks for delete
  using (app_has_any_perm(organization_id, array['orders:create', 'orders:update', 'orders:cancel']));
revoke all on work_locks from public, anon, authenticated;
grant select, insert, update, delete on work_locks to ops_app;
