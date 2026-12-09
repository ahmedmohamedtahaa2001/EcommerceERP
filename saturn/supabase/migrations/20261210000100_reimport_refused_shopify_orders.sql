-- Shopify orders refused for a SKU SATURN did not know (products deleted or
-- re-coded in Shopify), a line without a SKU, or a phone in Arabic digits are
-- now imported. Clearing the pull mark makes the next sync read every Shopify
-- order once more (oldest first, 1000 per run); orders already imported are
-- skipped, the refused ones are imported. Only stores with refused orders.
update shopify_connections c
   set orders_pulled_at = null
 where exists (
   select 1 from shopify_order_imports i
    where i.organization_id = c.organization_id and i.status = 'failed'
 );
