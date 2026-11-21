-- =============================================================================
-- ops-hub locations/bins port: match LocationRecord / BinRecord.
-- =============================================================================

-- locations: optional code, free-text address, timestamps.
alter table locations alter column code drop not null;
alter table locations alter column address drop default;
alter table locations alter column address drop not null;
alter table locations alter column address type text using nullif(address::text, '{}');
alter table locations add column updated_at timestamptz not null default now();
create trigger locations_updated_at before update on locations
  for each row execute function trg_set_updated_at();

-- bins: timestamps.
alter table bins
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();
create trigger bins_updated_at before update on bins
  for each row execute function trg_set_updated_at();

-- Locations and bins can be deleted by holders of warehouses:manage (policy
-- `*_write ... for all`). A location that still has stock is protected by the
-- stock tables' foreign keys (23503), which the API reports as 409.
grant delete on locations, bins to authenticated;
