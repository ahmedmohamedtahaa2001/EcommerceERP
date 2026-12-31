-- Call centre: indexes for the answered list and for today's calls per person,
-- and one function that waits its turn. No data is changed or removed. The index on
-- calls comes first: a call being saved writes in that order, so the two can't block
-- each other.
-- Going back: drop index if exists cod_attempts_actor_day_idx, cod_tasks_answered_idx;
-- the function may stay: it does what it did (20270102000100), one at a time.
set local lock_timeout = '5s';

create index if not exists cod_attempts_actor_day_idx
  on cod_attempts (organization_id, created_at desc, actor_id) where actor_id is not null;
create index if not exists cod_tasks_answered_idx
  on cod_tasks (organization_id, resolved_at desc, id) where status = 'resolved';

-- Leaving the team gives a person's customers back. It now waits for whoever is
-- handing out customers at that moment, so the two can't block each other.
create or replace function trg_release_confirmation_tasks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.active and exists (
       select 1 from roles r join role_permissions p on p.organization_id = r.organization_id and p.role_id = r.id
        where r.organization_id = new.organization_id and r.name = new.role and p.permission_key = 'orders:update') then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('call-queue:' || old.organization_id::text, 0));
  update cod_tasks set assigned_to = null, assigned_at = null
   where organization_id = old.organization_id and assigned_to = old.user_id and status in ('pending', 'needs_agent');
  return null;
end $$;
revoke all on function trg_release_confirmation_tasks() from public, anon, authenticated;
