-- =============================================================================
-- The current unit cost of a variant, for snapshotting onto a new order line.
--
-- variant_costs is readable only with reports:finance, so a sales agent
-- creating an order can't read it under RLS. This definer function returns
-- only the single number the snapshot needs, and only for a member of that
-- organization; it never exposes the cost history.
-- =============================================================================
create or replace function current_unit_cost(p_org uuid, p_variant uuid)
returns integer language sql stable security definer set search_path = public as $$
  select vc.unit_cost_minor
    from variant_costs vc
   where vc.organization_id = p_org
     and vc.variant_id = p_variant
     and vc.effective_from <= now()
     and (auth.uid() is null or app_is_member(p_org))
   order by vc.effective_from desc
   limit 1;
$$;
revoke execute on function current_unit_cost(uuid, uuid) from public, anon, authenticated;
grant execute on function current_unit_cost(uuid, uuid) to ops_app;
