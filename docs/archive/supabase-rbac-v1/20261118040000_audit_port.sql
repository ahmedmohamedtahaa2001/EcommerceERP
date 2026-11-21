-- =============================================================================
-- ops-hub audit port: actor types beyond Supabase users, text object ids,
-- and a writer function usable under RLS.
-- =============================================================================

alter table audit_logs
  add column actor_type text not null default 'user'
    check (actor_type in ('user','api_key','system')),
  add column actor_ref  text;              -- api key id, job name, ... (not a user)

alter table audit_logs alter column object_id type text using object_id::text;

-- Writes one audit row in the caller's transaction.
-- With a signed-in user the actor is forced to that user: it can't be spoofed.
-- The service context (API keys, jobs) states its own actor.
create or replace function write_audit(
  p_org uuid, p_action text, p_object_type text, p_object_id text,
  p_before jsonb, p_after jsonb,
  p_actor_type text default 'system', p_actor_ref text default null,
  p_request_id text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is not null then
    if not app_is_member(p_org) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    insert into audit_logs (organization_id, actor_user_id, actor_type, actor_ref, action,
                            object_type, object_id, before, after, request_id)
    values (p_org, auth.uid(), 'user', null, p_action,
            p_object_type, p_object_id, p_before, p_after, p_request_id)
    returning id into v_id;
  else
    insert into audit_logs (organization_id, actor_user_id, actor_type, actor_ref, action,
                            object_type, object_id, before, after, request_id)
    values (p_org, null, p_actor_type, p_actor_ref, p_action,
            p_object_type, p_object_id, p_before, p_after, p_request_id)
    returning id into v_id;
  end if;
  return v_id;
end $$;
revoke execute on function write_audit(uuid, text, text, text, jsonb, jsonb, text, text, text) from public, anon;
grant execute on function write_audit(uuid, text, text, text, jsonb, jsonb, text, text, text) to authenticated;
