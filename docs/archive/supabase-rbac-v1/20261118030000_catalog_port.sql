-- =============================================================================
-- ops-hub catalog port: columns the existing ProductRecord / VariantRecord
-- types carry, plus a narrow outbox writer usable under RLS.
-- Plan: docs/superpowers/plans/2026-11-18-ops-hub-onto-supabase.md (Task 5)
-- =============================================================================

-- products: free-text category (categories table stays for later), tags, images.
alter table products
  add column category text,
  add column tags     jsonb not null default '[]'::jsonb,
  add column images   jsonb not null default '[]'::jsonb;

-- variants: dimensions, images, updated_at (maintained by trigger).
alter table variants
  add column dimensions jsonb not null default '{}'::jsonb,
  add column images     jsonb not null default '[]'::jsonb,
  add column updated_at timestamptz not null default now();

create trigger variants_updated_at before update on variants
  for each row execute function trg_set_updated_at();

-- Stable constraint names the API maps to domain errors.
alter table variants rename constraint variants_organization_id_sku_key     to variants_org_sku_key;
alter table variants rename constraint variants_organization_id_barcode_key to variants_org_barcode_key;

-- -----------------------------------------------------------------------------
-- Outbox writer. outbox_events has no client write grant; this function lets
-- an active member of the organization (or the service context) append an
-- event inside the caller's transaction.
-- -----------------------------------------------------------------------------
create or replace function emit_outbox_event(p_org uuid, p_event_type text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is not null and not app_is_member(p_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_event_type !~ '^[a-z_]+\.[a-z_]+$' then
    raise exception 'invalid_event_type' using errcode = '22023';
  end if;
  insert into outbox_events (organization_id, event_type, payload)
  values (p_org, p_event_type, p_payload)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function emit_outbox_event(uuid, text, jsonb) from public, anon;
grant execute on function emit_outbox_event(uuid, text, jsonb) to authenticated;
