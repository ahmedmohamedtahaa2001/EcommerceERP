-- Whose turn it is to take the next lead.
--
-- The turn is kept in tenant_settings ('leads.routing.last'), a table only
-- people with settings:manage may write. Saving a lead moves the turn, so
-- everyone else who may add leads (sales, support, managers) was refused.
-- This function moves the turn, and only the turn, for anyone who may add or
-- change leads. It reads the routing rules itself: the caller chooses neither
-- the agents nor the result. The row lock makes leads saved at the same
-- moment take turns.
create or replace function app_next_lead_agent(p_org uuid) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  cfg      jsonb;
  the_role text;
  off_ids  text[];
  agents   uuid[];
  last_id  uuid;
  chosen   uuid;
begin
  -- Privileged context: background work (reassigning unanswered leads).
  if not app_is_privileged_context()
     and not app_has_any_perm(p_org, array['customers:update']) then
    raise exception 'not allowed to assign leads' using errcode = '42501';
  end if;

  select value into cfg from tenant_settings
   where organization_id = p_org and key = 'leads.routing';
  the_role := case when jsonb_typeof(cfg -> 'agentRole') = 'string' then nullif(cfg ->> 'agentRole', '') end;
  if jsonb_typeof(cfg -> 'offShiftUserIds') = 'array' then
    off_ids := array(select jsonb_array_elements_text(cfg -> 'offShiftUserIds'));
  end if;

  select array_agg(m.user_id order by m.user_id) into agents
    from memberships m
   where m.organization_id = p_org and m.active
     and m.role = coalesce(the_role, 'sales_agent')
     and m.user_id::text <> all (coalesce(off_ids, array[]::text[]));
  if agents is null then
    return null;
  end if;

  insert into tenant_settings (organization_id, key, value)
  values (p_org, 'leads.routing.last', 'null'::jsonb)
  on conflict (organization_id, key) do nothing;
  select case when value #>> '{}' ~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' then (value #>> '{}')::uuid end
    into last_id
    from tenant_settings
   where organization_id = p_org and key = 'leads.routing.last'
     for update;

  -- The next agent after the last one; back to the first at the end, or when
  -- the last one no longer takes leads.
  if last_id = any (agents) then
    select min(a::text)::uuid into chosen from unnest(agents) a where a > last_id;
  end if;
  chosen := coalesce(chosen, agents[1]);

  update tenant_settings set value = to_jsonb(chosen::text), updated_at = now()
   where organization_id = p_org and key = 'leads.routing.last';
  return chosen;
end $$;

revoke all on function app_next_lead_agent(uuid) from public, anon, authenticated;
grant execute on function app_next_lead_agent(uuid) to ops_app;
