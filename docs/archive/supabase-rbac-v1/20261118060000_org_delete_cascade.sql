-- =============================================================================
-- Fix: an organization with stock could not be deleted.
--
-- These tables carried organization_id only inside composite foreign keys
-- (NO ACTION), with no direct cascading key to organizations. Deleting an
-- organization cascaded to variants/roles/locations first, and the composite
-- keys on these tables then failed (found by the live locations test).
--
-- A direct ON DELETE CASCADE key to organizations removes their rows in the
-- same statement, so the NO ACTION composite checks (end of statement) pass.
-- =============================================================================

alter table bundle_components
  add constraint bundle_components_org_fkey foreign key (organization_id)
  references organizations(id) on delete cascade;

alter table role_permissions
  add constraint role_permissions_org_fkey foreign key (organization_id)
  references organizations(id) on delete cascade;

alter table stock_balances
  add constraint stock_balances_org_fkey foreign key (organization_id)
  references organizations(id) on delete cascade;

alter table stock_transfer_lines
  add constraint stock_transfer_lines_org_fkey foreign key (organization_id)
  references organizations(id) on delete cascade;

alter table user_locations
  add constraint user_locations_org_fkey foreign key (organization_id)
  references organizations(id) on delete cascade;
