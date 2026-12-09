-- Product cost ("cost per item") synced both ways with Shopify. The agreed
-- cost after the last sync tells which side changed since: that side wins;
-- if both changed, SATURN wins (its change is recorded with who made it).
alter table shopify_variant_links
  add column cost_synced_minor bigint;
