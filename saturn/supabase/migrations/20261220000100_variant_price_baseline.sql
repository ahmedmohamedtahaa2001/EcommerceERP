-- Price baseline per linked variant: the price and compare-at price SATURN
-- and Shopify last agreed on (set at each pull and each push). When both
-- sides changed a product, prices then merge field by field
-- (contexts/integration/integrations/shopify/price-merge.ts): a price changed
-- only in Shopify is kept even if a SATURN edit to something else is newer.
-- Additive only; nothing is sent to Shopify.

alter table shopify_variant_links
  add column if not exists synced_price_minor integer,
  add column if not exists synced_compare_at_minor integer,
  add column if not exists prices_synced_at timestamptz;

comment on column shopify_variant_links.synced_price_minor is
  'Variant price (minor units) both SATURN and Shopify last agreed on; see prices_synced_at.';
comment on column shopify_variant_links.prices_synced_at is
  'When the price baseline was set; null = unknown (SATURN''s price is kept, as before).';

-- Start from today's prices, except products with an edit still waiting to
-- be sent (SATURN and Shopify may differ there; their baseline stays unknown
-- until the next pull or push sets it).
update shopify_variant_links l
   set synced_price_minor = v.price_minor,
       synced_compare_at_minor = v.compare_at_price_minor,
       prices_synced_at = now()
  from variants v
 where v.id = l.variant_id
   and v.organization_id = l.organization_id
   and l.prices_synced_at is null
   and not exists (
     select 1 from shopify_pending_writes w
      where w.organization_id = v.organization_id and w.kind = 'product'
        and w.entity_id = v.product_id and w.done_at is null);
