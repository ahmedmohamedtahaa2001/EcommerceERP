-- The background Bosta sync needs to know which businesses to sync before it
-- can act as any one of them. Row-level security hides every row until a
-- tenant is set, so this narrow function (running as its owner) returns only
-- the ids of businesses with an active Bosta link, nothing else.
CREATE OR REPLACE FUNCTION public.bosta_connected_tenants()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT tenant_id FROM public.bosta_connections WHERE active
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.bosta_connected_tenants() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.bosta_connected_tenants() TO ops_hub_app;
